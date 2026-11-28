import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { brand } from '@repo/config/brand'
import {
	destroyTenantDb,
	getTenantDb,
	provisionTenantDb,
	voiceCallReviews,
	voiceCalls,
} from '@repo/tenant-db'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findActiveOrganizationById } from '../lib/origin.ts'
import { voiceOperatorRoutes, voiceSystemRoutes } from './voice.ts'

vi.mock('@repo/sms', () => ({
	sendSms: vi.fn().mockResolvedValue({ success: true }),
}))
vi.mock('../lib/tenant-email.ts', () => ({
	sendTenantEmail: vi.fn().mockResolvedValue({
		status: 'success',
		data: { messageId: 'm1' },
	}),
}))
vi.mock('../lib/origin.ts', () => ({
	findActiveOrganizationById: vi.fn(),
	resolveOrganizationForBrowserAuth: vi.fn(),
}))

const orgId = 'clw9x0a12000008l00review1'
const otherOrgId = 'clw9x0a12000008l00review2'
const internalToken = 'test-internal-token-123456789'
const voiceToken = 'test-voice-agent-token-0123456789abcdef'
const operatorSecret = 'test-operator-secret-123456789'
const orgFor = (id: string) =>
	({
		id,
		slug: 'acme',
		name: 'Acme',
		customDomain: null,
		hasProvisionedDb: true,
		dataRegion: 'us',
	}) as Awaited<ReturnType<typeof findActiveOrganizationById>>

async function operatorJwt(
	claims: Record<string, unknown> = {},
	options: { secret?: string; organization?: string } = {},
) {
	return new SignJWT({
		orgId: options.organization ?? orgId,
		role: 'operator',
		scope: 'phone_calls',
		...claims,
	})
		.setProtectedHeader({ alg: 'HS256' })
		.setAudience('tenant-api-operator')
		.setIssuer(brand.shortName)
		.setExpirationTime('1h')
		.sign(new TextEncoder().encode(options.secret ?? operatorSecret))
}

describe('call reviews (#354)', () => {
	let tempDir: string
	let app: Hono

	const as = (userId: string | null, claims: Record<string, unknown> = {}) =>
		operatorJwt({ ...(userId ? { sub: userId } : {}), ...claims })
	const editor = (userId = 'user-a') => as(userId, { canUpdate: true })
	const reader = (userId = 'user-a') => as(userId)

	const send = (route: string, token: string, method = 'GET', body?: unknown) =>
		app.request(route, {
			method,
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		})

	async function finishedCall(roomName: string, turns = 3) {
		const started = await app.request('/api/voice/calls', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${voiceToken}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ orgId, channel: 'phone', roomName }),
		})
		const { callId } = (await started.json()) as { callId: string }
		const finished = await app.request(`/api/voice/calls/${callId}/finish`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${voiceToken}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				orgId,
				outcome: 'resolved',
				summary: 'Asked about gluten free',
				durationSeconds: 60,
				transcript: Array.from({ length: turns }, (_, index) => ({
					role: index % 2 === 0 ? 'caller' : 'agent',
					text: `turn ${index}`,
					at: index * 5,
				})),
			}),
		})
		expect(finished.status).toBe(200)
		return callId
	}

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-reviews-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.INTERNAL_COMMAND_TOKEN = internalToken
		process.env.VOICE_AGENT_TOKEN = voiceToken
		process.env.TENANT_OPERATOR_TOKEN = operatorSecret
		vi.mocked(findActiveOrganizationById).mockImplementation(async (id) =>
			id === orgId || id === otherOrgId ? orgFor(id) : null,
		)
		await provisionTenantDb(orgId)
		await provisionTenantDb(otherOrgId)
		app = new Hono()
		app.route('/api/voice', voiceSystemRoutes)
		app.route('/operator/calls', voiceOperatorRoutes)
	})

	afterEach(async () => {
		await destroyTenantDb(orgId).catch(() => {})
		await destroyTenantDb(otherOrgId).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	describe('writing a review', () => {
		it('marks a call Needs improvement with reasons, a note and a transcript line, and edits it later', async () => {
			const callId = await finishedCall('room-1')
			const created = await send(
				`/operator/calls/${callId}/review`,
				await editor(),
				'PUT',
				{
					verdict: 'needs_improvement',
					reasons: ['wrong_or_missing_answer', 'order_mistake'],
					note: 'Said we have no gluten free pasta',
					transcriptOffset: 1,
				},
			)
			expect(created.status).toBe(200)
			expect(await created.json()).toMatchObject({
				success: true,
				review: {
					verdict: 'needs_improvement',
					reasons: ['wrong_or_missing_answer', 'order_mistake'],
					note: 'Said we have no gluten free pasta',
					transcriptOffset: 1,
					mine: true,
				},
			})

			const edited = await send(
				`/operator/calls/${callId}/review`,
				await editor(),
				'PUT',
				{ verdict: 'good' },
			)
			expect(edited.status).toBe(200)
			const db = await getTenantDb(orgId)
			const rows = await db.select().from(voiceCallReviews)
			// Still one row for this member and call.
			expect(rows).toHaveLength(1)
			expect(rows[0]).toMatchObject({
				callId,
				reviewerUserId: 'user-a',
				verdict: 'good',
				reasons: [],
				note: null,
				transcriptOffset: null,
			})
		})

		it('keeps one review per member per call', async () => {
			const callId = await finishedCall('room-2')
			await send(
				`/operator/calls/${callId}/review`,
				await editor('user-a'),
				'PUT',
				{ verdict: 'good' },
			)
			await send(
				`/operator/calls/${callId}/review`,
				await editor('user-b'),
				'PUT',
				{ verdict: 'needs_improvement', reasons: ['other'] },
			)
			const db = await getTenantDb(orgId)
			expect(await db.select().from(voiceCallReviews)).toHaveLength(2)

			const detail = await send(
				`/operator/calls/${callId}`,
				await reader('user-b'),
			)
			const body = (await detail.json()) as {
				reviews: Array<{ verdict: string; mine: boolean }>
			}
			expect(body.reviews).toHaveLength(2)
			expect(body.reviews.filter((review) => review.mine)).toEqual([
				expect.objectContaining({ verdict: 'needs_improvement' }),
			])
			// A member is never named to the browser.
			expect(JSON.stringify(body.reviews)).not.toContain('user-a')
			expect(JSON.stringify(body.reviews)).not.toContain('user-b')
		})

		it('rejects a review that does not make sense', async () => {
			const callId = await finishedCall('room-3', 2)
			const put = async (body: unknown) =>
				(
					await send(
						`/operator/calls/${callId}/review`,
						await editor(),
						'PUT',
						body,
					)
				).status
			expect(await put({ verdict: 'needs_improvement' })).toBe(400)
			expect(await put({ verdict: 'needs_improvement', reasons: [] })).toBe(400)
			expect(await put({ verdict: 'good', reasons: ['other'] })).toBe(400)
			expect(
				await put({ verdict: 'needs_improvement', reasons: ['made_up'] }),
			).toBe(400)
			expect(
				await put({
					verdict: 'needs_improvement',
					reasons: ['other'],
					note: 'x'.repeat(1001),
				}),
			).toBe(400)
			// The call has two turns: line 5 is not in it.
			expect(
				await put({
					verdict: 'needs_improvement',
					reasons: ['other'],
					transcriptOffset: 5,
				}),
			).toBe(400)
			const missing = await send(
				'/operator/calls/00000000-0000-4000-8000-000000000000/review',
				await editor(),
				'PUT',
				{ verdict: 'good' },
			)
			expect(missing.status).toBe(404)
			const db = await getTenantDb(orgId)
			expect(await db.select().from(voiceCallReviews)).toHaveLength(0)
		})

		it('lets a member withdraw only their own review', async () => {
			const callId = await finishedCall('room-4')
			await send(
				`/operator/calls/${callId}/review`,
				await editor('user-a'),
				'PUT',
				{ verdict: 'good' },
			)
			const other = await send(
				`/operator/calls/${callId}/review`,
				await editor('user-b'),
				'DELETE',
			)
			expect(other.status).toBe(404)
			const own = await send(
				`/operator/calls/${callId}/review`,
				await editor('user-a'),
				'DELETE',
			)
			expect(own.status).toBe(200)
			const db = await getTenantDb(orgId)
			expect(await db.select().from(voiceCallReviews)).toHaveLength(0)
		})
	})

	describe('security', () => {
		const routes = (callId: string) =>
			[
				['PUT', `/operator/calls/${callId}/review`, { verdict: 'good' }],
				['DELETE', `/operator/calls/${callId}/review`, undefined],
				['GET', '/operator/calls/review-stats', undefined],
				['GET', '/operator/calls?review=needs_improvement', undefined],
			] as const

		it('refuses a missing, forged or wrong-scope token on every new route', async () => {
			const callId = await finishedCall('room-sec-1')
			const forged = await operatorJwt(
				{ sub: 'user-a', canUpdate: true },
				{ secret: 'some-other-secret-1234567890' },
			)
			const wrongScope = await operatorJwt({
				sub: 'user-a',
				canUpdate: true,
				scope: 'mailbox',
			})
			for (const [method, route, body] of routes(callId)) {
				const none = await app.request(route, {
					method,
					body: body ? JSON.stringify(body) : undefined,
				})
				expect(none.status, `${method} ${route} without a token`).toBe(401)
				for (const token of [forged, wrongScope]) {
					const refused = await send(route, token, method, body)
					expect(refused.status, `${method} ${route}`).toBe(401)
				}
			}
		})

		it('lets a read-only token read but never write a review', async () => {
			const callId = await finishedCall('room-sec-2')
			const put = await send(
				`/operator/calls/${callId}/review`,
				await reader(),
				'PUT',
				{ verdict: 'good' },
			)
			expect(put.status).toBe(403)
			const del = await send(
				`/operator/calls/${callId}/review`,
				await reader(),
				'DELETE',
			)
			expect(del.status).toBe(403)
			expect(
				(await send('/operator/calls/review-stats', await reader())).status,
			).toBe(200)
			expect(
				(await send(`/operator/calls/${callId}`, await reader())).status,
			).toBe(200)
			const db = await getTenantDb(orgId)
			expect(await db.select().from(voiceCallReviews)).toHaveLength(0)
		})

		it('refuses a write from a token that names no member', async () => {
			const callId = await finishedCall('room-sec-3')
			const noSubject = await as(null, { canUpdate: true })
			const res = await send(
				`/operator/calls/${callId}/review`,
				noSubject,
				'PUT',
				{ verdict: 'good' },
			)
			expect(res.status).toBe(403)
		})

		it("does not reach another organization's calls or reviews", async () => {
			const callId = await finishedCall('room-sec-4')
			await send(`/operator/calls/${callId}/review`, await editor(), 'PUT', {
				verdict: 'needs_improvement',
				reasons: ['other'],
				note: 'secret',
			})
			const intruder = await operatorJwt(
				{ sub: 'user-z', canUpdate: true },
				{ organization: otherOrgId },
			)
			const put = await send(
				`/operator/calls/${callId}/review`,
				intruder,
				'PUT',
				{ verdict: 'good' },
			)
			expect(put.status).toBe(404)
			const detail = await send(`/operator/calls/${callId}`, intruder)
			expect(detail.status).toBe(404)
			const stats = await send('/operator/calls/review-stats', intruder)
			expect(await stats.json()).toMatchObject({ needsImprovement: 0 })
			const list = await send(
				'/operator/calls?review=needs_improvement',
				intruder,
			)
			expect(((await list.json()) as { calls: unknown[] }).calls).toHaveLength(
				0,
			)
		})

		it('refuses an organization from another region', async () => {
			const callId = await finishedCall('room-sec-5')
			vi.mocked(findActiveOrganizationById).mockResolvedValue({
				...orgFor(orgId)!,
				dataRegion: 'ksa',
			})
			for (const [method, route, body] of routes(callId)) {
				const res = await send(route, await editor(), method, body)
				expect(res.status, `${method} ${route}`).toBe(409)
			}
		})
	})

	describe('filters and counts', () => {
		it('filters the list by review state', async () => {
			const marked = await finishedCall('room-f-1')
			const fine = await finishedCall('room-f-2')
			const untouched = await finishedCall('room-f-3')
			await send(`/operator/calls/${marked}/review`, await editor(), 'PUT', {
				verdict: 'needs_improvement',
				reasons: ['should_have_transferred'],
			})
			await send(`/operator/calls/${fine}/review`, await editor(), 'PUT', {
				verdict: 'good',
			})
			// A call still in progress is not "not reviewed" yet.
			await app.request('/api/voice/calls', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${voiceToken}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ orgId, channel: 'phone', roomName: 'live' }),
			})

			const ids = async (query: string) =>
				(
					(await (
						await send(`/operator/calls${query}`, await reader())
					).json()) as { calls: Array<{ id: string }> }
				).calls
					.map((call) => call.id)
					.sort()
			expect(await ids('?review=needs_improvement')).toEqual([marked])
			expect(await ids('?review=unreviewed')).toEqual([untouched])
			expect(await ids('')).toHaveLength(4)
			expect(
				(await send('/operator/calls?review=nonsense', await reader())).status,
			).toBe(400)

			const all = (await (
				await send('/operator/calls', await reader())
			).json()) as {
				calls: Array<{ id: string; reviewVerdict: string | null }>
			}
			const verdictOf = (id: string) =>
				all.calls.find((call) => call.id === id)?.reviewVerdict
			expect(verdictOf(marked)).toBe('needs_improvement')
			expect(verdictOf(fine)).toBe('good')
			expect(verdictOf(untouched)).toBeNull()
		})

		it('counts calls marked this week and the reasons, once per call', async () => {
			const first = await finishedCall('room-c-1')
			const second = await finishedCall('room-c-2')
			for (const user of ['user-a', 'user-b']) {
				await send(
					`/operator/calls/${first}/review`,
					await editor(user),
					'PUT',
					{
						verdict: 'needs_improvement',
						reasons: ['wrong_or_missing_answer'],
					},
				)
			}
			await send(`/operator/calls/${second}/review`, await editor(), 'PUT', {
				verdict: 'needs_improvement',
				reasons: ['wrong_or_missing_answer', 'too_slow_or_wordy'],
				note: 'free text with a guest name',
			})
			const res = await send('/operator/calls/review-stats', await reader())
			const stats = await res.json()
			expect(stats).toEqual({
				days: 7,
				needsImprovement: 2,
				good: 0,
				byReason: { wrong_or_missing_answer: 2, too_slow_or_wordy: 1 },
			})
			// Counts only: never a note.
			expect(JSON.stringify(stats)).not.toContain('guest name')
			expect(
				(await send('/operator/calls/review-stats?days=0', await reader()))
					.status,
			).toBe(400)

			// An old review is outside the week.
			const db = await getTenantDb(orgId)
			await db
				.update(voiceCallReviews)
				.set({ updatedAt: Date.now() - 8 * 86_400_000 })
			const quiet = await (
				await send('/operator/calls/review-stats', await reader())
			).json()
			expect(quiet).toMatchObject({ needsImprovement: 0 })
		})
	})

	describe('retention', () => {
		it('deleting a call removes its review note and transcript reference but keeps the reason counts', async () => {
			const callId = await finishedCall('room-r-1')
			await send(`/operator/calls/${callId}/review`, await editor(), 'PUT', {
				verdict: 'needs_improvement',
				reasons: ['didnt_understand'],
				note: 'Caller Maria asked for her allergy to be noted',
				transcriptOffset: 0,
			})
			const deleted = await send(
				`/operator/calls/${callId}`,
				await as('user-a', { canDelete: true }),
				'DELETE',
			)
			expect(deleted.status).toBe(200)
			const db = await getTenantDb(orgId)
			expect(await db.select().from(voiceCalls)).toHaveLength(0)
			const [row] = await db.select().from(voiceCallReviews)
			expect(row).toMatchObject({
				callId: null,
				note: null,
				transcriptOffset: null,
				verdict: 'needs_improvement',
				reasons: ['didnt_understand'],
			})
			const stats = await (
				await send('/operator/calls/review-stats', await reader())
			).json()
			expect(stats).toMatchObject({
				needsImprovement: 1,
				byReason: { didnt_understand: 1 },
			})
		})

		it('erasing a caller removes the notes on their calls', async () => {
			const started = await app.request('/api/voice/calls', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${voiceToken}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({
					orgId,
					channel: 'phone',
					roomName: 'room-r-2',
					callerPhone: '+12125551234',
				}),
			})
			const { callId } = (await started.json()) as { callId: string }
			await send(`/operator/calls/${callId}/review`, await editor(), 'PUT', {
				verdict: 'needs_improvement',
				reasons: ['other'],
				note: 'caller gave an address',
			})
			const erased = await send(
				'/operator/calls/erase',
				await as('user-a', { canDelete: true }),
				'POST',
				{ phone: '+12125551234' },
			)
			expect(erased.status).toBe(200)
			const db = await getTenantDb(orgId)
			const rows = await db.select().from(voiceCallReviews)
			expect(rows).toHaveLength(1)
			expect(rows[0]).toMatchObject({ callId: null, note: null })
		})

		it('clears the note and line reference when the retention purge clears the transcript', async () => {
			const keep = await finishedCall('room-r-3')
			const expired = await finishedCall('room-r-4')
			for (const callId of [keep, expired]) {
				await send(`/operator/calls/${callId}/review`, await editor(), 'PUT', {
					verdict: 'needs_improvement',
					reasons: ['other'],
					note: 'a note',
					transcriptOffset: 1,
				})
			}
			const db = await getTenantDb(orgId)
			await db
				.update(voiceCalls)
				.set({ transcriptExpiresAt: new Date(Date.now() - 86_400_000) })
				.where(eq(voiceCalls.id, expired))
			const purged = await app.request('/api/voice/retention/purge', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${internalToken}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ orgId, dataRegion: 'us' }),
			})
			expect(purged.status).toBe(200)
			const reviews = await db.select().from(voiceCallReviews)
			const byCall = new Map(reviews.map((row) => [row.callId, row]))
			expect(byCall.get(expired)).toMatchObject({
				note: null,
				transcriptOffset: null,
				verdict: 'needs_improvement',
				reasons: ['other'],
			})
			expect(byCall.get(keep)).toMatchObject({
				note: 'a note',
				transcriptOffset: 1,
			})
		})
	})
})
