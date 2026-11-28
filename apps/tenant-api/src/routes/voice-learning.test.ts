import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { brand } from '@repo/config/brand'
import {
	destroyTenantDb,
	getTenantDb,
	phoneAgentSuggestions,
	provisionTenantDb,
	voiceCallRequests,
	voiceCallReviews,
	voiceCalls,
} from '@repo/tenant-db'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findActiveOrganizationById } from '../lib/origin.ts'
import {
	type LearningModel,
	type LearningModelInput,
} from '../services/phone-agent-learning.ts'
import {
	setLearningModelForTest,
	voiceOperatorRoutes,
	voiceSystemRoutes,
} from './voice.ts'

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

const orgId = 'clw9x0a12000008l00learn01'
const otherOrgId = 'clw9x0a12000008l00learn02'
const internalToken = 'test-internal-token-123456789'
const voiceToken = 'test-voice-agent-token-0123456789abcdef'
const operatorSecret = 'test-operator-secret-123456789'
const DAY = 86_400_000
// A Wednesday, so the weekly claim is easy to reason about.
const NOW = Date.UTC(2026, 10, 25, 15, 0, 0)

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

type Turn = { role: 'agent' | 'caller'; text: string; at: number }
const turns = (...lines: string[]): Turn[] =>
	lines.map((text, index) => ({
		role: index % 2 === 0 ? 'caller' : 'agent',
		text,
		at: index * 6,
	}))

describe('phone agent learning (#200)', () => {
	let tempDir: string
	let app: Hono
	let model: ReturnType<typeof vi.fn<LearningModel>>
	let seq = 0

	const claims = (extra: Record<string, unknown> = {}) =>
		operatorJwt({ sub: 'user-a', learning: true, ...extra })
	const reader = () => claims()
	const editor = () => claims({ canUpdate: true, canEditAgent: true })

	const send = (route: string, token: string, method = 'GET', body?: unknown) =>
		app.request(route, {
			method,
			headers: {
				Authorization: `Bearer ${token}`,
				'Content-Type': 'application/json',
			},
			...(body === undefined || method === 'GET'
				? {}
				: { body: JSON.stringify(body) }),
		})

	async function seedCall(
		overrides: Partial<typeof voiceCalls.$inferInsert> = {},
	) {
		const db = await getTenantDb(orgId)
		seq += 1
		const startedAt = overrides.startedAt ?? new Date(NOW - 2 * DAY)
		const [row] = await db
			.insert(voiceCalls)
			.values({
				channel: 'phone',
				roomName: `room-${seq}`,
				callerPhone: '+12125559876',
				purpose: 'business_information',
				outcome: 'resolved',
				summary: 'A caller asked a question',
				transcript: turns(
					'Hi, do you have a kids menu?',
					'I am not sure about that, sorry.',
				),
				startedAt,
				endedAt: new Date(startedAt.getTime() + 60_000),
				durationSeconds: 60,
				transcriptExpiresAt: new Date(NOW + 30 * DAY),
				...overrides,
			})
			.returning({ id: voiceCalls.id })
		return row!.id
	}

	const runDraft = (now = NOW) => {
		vi.setSystemTime(now)
		return app.request('/api/voice/learning/run', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${internalToken}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ orgId, dataRegion: 'us' }),
		})
	}

	const suggestion = (
		question: string,
		calls: number[],
		extra: Record<string, unknown> = {},
	) => ({
		kind: 'faq',
		question,
		answer: '',
		askedCount: 3,
		calls,
		...extra,
	})

	beforeEach(async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(NOW)
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-learning-'))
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
		model = vi.fn<LearningModel>().mockResolvedValue({ suggestions: [] })
		setLearningModelForTest(model)
		app = new Hono()
		app.route('/api/voice', voiceSystemRoutes)
		app.route('/operator/calls', voiceOperatorRoutes)
	})

	afterEach(async () => {
		vi.useRealTimers()
		setLearningModelForTest(null)
		await destroyTenantDb(orgId).catch(() => {})
		await destroyTenantDb(otherOrgId).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	describe('drafting', () => {
		it('stores a suggestion with the calls it came from, and nothing is applied', async () => {
			const first = await seedCall()
			const second = await seedCall({
				transcript: turns('Is there a kids menu?', 'Let me check.'),
			})
			model.mockResolvedValue({
				suggestions: [suggestion('Do you have a kids menu?', [0, 1])],
			})
			const res = await runDraft()
			expect(await res.json()).toMatchObject({ status: 'drafted', drafted: 1 })

			const list = await send('/operator/calls/suggestions', await reader())
			const { suggestions } = (await list.json()) as {
				suggestions: Array<{
					kind: string
					payload: { question: string; askedCount: number }
					sourceCalls: Array<{ id: string }>
					status: string
				}>
			}
			expect(suggestions).toHaveLength(1)
			expect(suggestions[0]).toMatchObject({
				kind: 'faq',
				status: 'open',
				payload: { question: 'Do you have a kids menu?', askedCount: 3 },
			})
			expect(suggestions[0]!.sourceCalls.map((call) => call.id).sort()).toEqual(
				[first, second].sort(),
			)
		})

		it('never gives the model a caller number or name, and drops a suggestion that carries one', async () => {
			const db = await getTenantDb(orgId)
			const callId = await seedCall({
				callerPhone: '+12125559876',
				transcript: turns(
					'Hi, my name is Maria Lopez and my number is 212-555-9876.',
					'Thanks Maria Lopez. Do you cater gluten free orders?',
					'Email me at maria@example.com',
					'Noted.',
				),
			})
			await db.insert(voiceCallRequests).values({
				callId,
				type: 'callback',
				callerName: 'Priya Natarajan',
				callerPhone: '+12125551111',
				details: {},
			})
			model.mockImplementation(async (input: LearningModelInput) => {
				const seen = JSON.stringify(input)
				expect(seen).not.toMatch(
					/212|555|maria|lopez|priya|natarajan|example\.com/i,
				)
				return {
					suggestions: [
						suggestion('Do you cater gluten free orders?', [0]),
						// A model that echoes a name, a number or an email is not trusted.
						suggestion('Call Maria Lopez back about catering', [0]),
						suggestion('Ring 212-555-9876 for catering', [0]),
						suggestion('Write to maria@example.com', [0]),
						suggestion('Should we ask Priya Natarajan?', [0]),
					],
				}
			})
			const res = await runDraft()
			expect(await res.json()).toMatchObject({ status: 'drafted', drafted: 1 })
			const rows = await db.select().from(phoneAgentSuggestions)
			expect(rows).toHaveLength(1)
			const stored = JSON.stringify(rows)
			expect(stored).not.toMatch(
				/212|555|maria|lopez|priya|natarajan|example\.com/i,
			)
		})

		it('sends marked calls first with their reasons and never the review note', async () => {
			const db = await getTenantDb(orgId)
			await seedCall({ outcome: 'resolved' })
			const marked = await seedCall({
				outcome: 'escalated',
				transcript: turns('Do you have vegan options?', 'No, none at all.'),
			})
			await db.insert(voiceCallReviews).values({
				callId: marked,
				reviewerUserId: 'user-a',
				verdict: 'needs_improvement',
				reasons: ['wrong_or_missing_answer'],
				note: 'Told the guest Karim at the bar does not cook',
				transcriptOffset: 1,
			})
			await runDraft()
			const input = model.mock.calls[0]![0]
			expect(input.calls[0]!.marked).toEqual({
				reasons: ['wrong_or_missing_answer'],
				line: 'No, none at all.',
			})
			expect(JSON.stringify(input)).not.toContain('Karim')
			expect(input.calls[1]!.marked).toBeNull()
		})

		it('keeps at most ten open and drafts nothing more when ten wait', async () => {
			const db = await getTenantDb(orgId)
			await seedCall()
			for (let index = 0; index < 8; index++) {
				await db.insert(phoneAgentSuggestions).values({
					kind: 'faq',
					payload: {
						question: `Existing ${index}?`,
						answer: '',
						askedCount: 1,
					},
					sourceCallIds: [],
					fingerprint: `existing-${index}`,
					createdAt: NOW - DAY,
					expiresAt: NOW + 29 * DAY,
				})
			}
			model.mockResolvedValue({
				suggestions: ['A', 'B', 'C', 'D', 'E'].map((letter) =>
					suggestion(`Question ${letter}?`, [0]),
				),
			})
			expect(await (await runDraft()).json()).toMatchObject({
				status: 'drafted',
				drafted: 2,
			})
			expect(model.mock.calls[0]![0].limit).toBe(2)
			const open = await db.select().from(phoneAgentSuggestions)
			expect(open.filter((row) => row.status === 'open')).toHaveLength(10)

			// Next week there is no room, so the model is not even asked.
			model.mockClear()
			expect(await (await runDraft(NOW + 7 * DAY)).json()).toEqual({
				status: 'no_room',
			})
			expect(model).not.toHaveBeenCalled()
		})

		it('expires an undecided suggestion after 30 days and does not list it', async () => {
			const db = await getTenantDb(orgId)
			const [old] = await db
				.insert(phoneAgentSuggestions)
				.values({
					kind: 'faq',
					payload: { question: 'Old?', answer: '', askedCount: 1 },
					sourceCallIds: [],
					fingerprint: 'old',
					createdAt: NOW - 31 * DAY,
					expiresAt: NOW - DAY,
				})
				.returning({ id: phoneAgentSuggestions.id })
			const list = await send('/operator/calls/suggestions', await reader())
			expect(
				((await list.json()) as { suggestions: unknown[] }).suggestions,
			).toEqual([])
			const [row] = await db
				.select()
				.from(phoneAgentSuggestions)
				.where(eq(phoneAgentSuggestions.id, old!.id))
			expect(row!.status).toBe('expired')
			// An expired suggestion cannot be approved either.
			const approve = await send(
				`/operator/calls/suggestions/${old!.id}`,
				await editor(),
				'PATCH',
				{ status: 'approved' },
			)
			expect(approve.status).toBe(409)
		})

		it('does not propose a rejected suggestion again for 90 days', async () => {
			await seedCall()
			model.mockResolvedValue({
				suggestions: [suggestion('Do you have a kids menu?', [0])],
			})
			await runDraft()
			const db = await getTenantDb(orgId)
			const [row] = await db.select().from(phoneAgentSuggestions)
			const rejected = await send(
				`/operator/calls/suggestions/${row!.id}`,
				await editor(),
				'PATCH',
				{ status: 'rejected' },
			)
			expect(rejected.status).toBe(200)

			// A week later, worded differently: still the same subject.
			model.mockResolvedValue({
				suggestions: [suggestion('do you have a KIDS menu', [0])],
			})
			expect(await (await runDraft(NOW + 7 * DAY)).json()).toMatchObject({
				drafted: 0,
			})
			expect(await db.select().from(phoneAgentSuggestions)).toHaveLength(1)

			// 91 days after the rejection it may come back.
			await db.update(voiceCalls).set({
				startedAt: new Date(NOW + 90 * DAY),
				transcriptExpiresAt: new Date(NOW + 200 * DAY),
			})
			expect(await (await runDraft(NOW + 98 * DAY)).json()).toMatchObject({
				drafted: 1,
			})
			expect(await db.select().from(phoneAgentSuggestions)).toHaveLength(2)
		})

		it('drafts once a week, and tries again after a model failure', async () => {
			await seedCall()
			model.mockResolvedValue({
				suggestions: [suggestion('Do you take reservations?', [0])],
			})
			expect(await (await runDraft()).json()).toMatchObject({
				status: 'drafted',
			})
			expect(await (await runDraft(NOW + DAY)).json()).toEqual({
				status: 'already_ran',
			})

			model.mockRejectedValueOnce(new Error('model down'))
			expect(await (await runDraft(NOW + 7 * DAY)).json()).toEqual({
				status: 'model_failed',
			})
			// The claim was given back, so the next daily pass tries again.
			model.mockResolvedValue({ suggestions: [] })
			expect(await (await runDraft(NOW + 8 * DAY)).json()).toMatchObject({
				status: 'drafted',
			})
		})

		it('reads only phone calls with a transcript still inside retention', async () => {
			await seedCall({ channel: 'web_test' })
			await seedCall({ transcript: [] })
			await seedCall({ transcriptExpiresAt: new Date(NOW - DAY) })
			await seedCall({ endedAt: null })
			expect(await (await runDraft()).json()).toEqual({ status: 'no_calls' })
			expect(model).not.toHaveBeenCalled()
		})

		it('refuses a model answer that is not what was asked for', async () => {
			await seedCall()
			model.mockResolvedValue({
				suggestions: [
					{ kind: 'faq', question: '', calls: [0] },
					{ kind: 'faq', question: 'No source call', calls: [] },
					{ kind: 'faq', question: 'Source outside the batch', calls: [9] },
					{ kind: 'nonsense', question: 'x', calls: [0] },
					'garbage',
				],
			})
			expect(await (await runDraft()).json()).toMatchObject({ drafted: 0 })
		})

		it('requires the internal token and drafts nowhere without an in-region model', async () => {
			setLearningModelForTest(null)
			const noToken = await app.request('/api/voice/learning/run', {
				method: 'POST',
				body: JSON.stringify({ orgId, dataRegion: 'us' }),
			})
			expect(noToken.status).toBe(401)
			const voiceTokenOnly = await app.request('/api/voice/learning/run', {
				method: 'POST',
				headers: { Authorization: `Bearer ${voiceToken}` },
				body: JSON.stringify({ orgId, dataRegion: 'us' }),
			})
			expect(voiceTokenOnly.status).toBe(401)
			const res = await runDraft()
			expect(await res.json()).toEqual({ status: 'model_unavailable' })
		})
	})

	describe('deciding', () => {
		async function openSuggestion() {
			const db = await getTenantDb(orgId)
			const [row] = await db
				.insert(phoneAgentSuggestions)
				.values({
					kind: 'faq',
					payload: { question: 'Kids menu?', answer: '', askedCount: 4 },
					sourceCallIds: [],
					fingerprint: 'kids',
					createdAt: NOW,
					expiresAt: NOW + 30 * DAY,
				})
				.returning({ id: phoneAgentSuggestions.id })
			return row!.id
		}

		it('lets an editor approve with edits, once', async () => {
			const id = await openSuggestion()
			const res = await send(
				`/operator/calls/suggestions/${id}`,
				await editor(),
				'PATCH',
				{
					status: 'approved',
					edited: {
						kind: 'faq',
						payload: {
							question: 'Do you have a kids menu?',
							answer: 'Yes, for ages 12 and under.',
							askedCount: 4,
						},
					},
				},
			)
			expect(res.status).toBe(200)
			expect(await res.json()).toMatchObject({
				kind: 'faq',
				payload: { answer: 'Yes, for ages 12 and under.' },
			})
			const again = await send(
				`/operator/calls/suggestions/${id}`,
				await editor(),
				'PATCH',
				{ status: 'rejected' },
			)
			expect(again.status).toBe(409)
		})

		it('refuses an edit that adds a number or an email, and a kind that does not match', async () => {
			const id = await openSuggestion()
			const attempt = async (payload: unknown, kind = 'faq') =>
				(
					await send(
						`/operator/calls/suggestions/${id}`,
						await editor(),
						'PATCH',
						{ status: 'approved', edited: { kind, payload } },
					)
				).status
			expect(
				await attempt({
					question: 'Kids menu?',
					answer: 'Call 212-555-0100 to ask',
					askedCount: 1,
				}),
			).toBe(422)
			expect(
				await attempt({ term: 'x', sayAs: '', askedCount: 1 }, 'term'),
			).toBe(400)
			expect(await attempt({ question: '' })).toBe(400)
		})

		it('needs the phone agent edit permission to decide', async () => {
			const id = await openSuggestion()
			for (const token of [await reader(), await claims({ canUpdate: true })]) {
				const res = await send(
					`/operator/calls/suggestions/${id}`,
					token,
					'PATCH',
					{ status: 'rejected' },
				)
				expect(res.status).toBe(403)
			}
			const db = await getTenantDb(orgId)
			const [row] = await db.select().from(phoneAgentSuggestions)
			expect(row!.status).toBe('open')
		})
	})

	describe('search', () => {
		const search = async (query: string, token?: string) => {
			const res = await send(
				`/operator/calls/search?${query}`,
				token ?? (await reader()),
			)
			return res
		}
		const ids = async (query: string) =>
			(
				(await (await search(query)).json()) as { hits: Array<{ id: string }> }
			).hits.map((hit) => hit.id)

		it('finds calls by what was said, with a snippet and the matching turn', async () => {
			const gluten = await seedCall({
				transcript: turns(
					'Hello there',
					'How can I help?',
					'Is your pasta gluten free?',
					'Yes it is.',
				),
			})
			await seedCall({ transcript: turns('Table for two', 'Sure') })
			const res = await search('q=GLUTEN')
			const body = (await res.json()) as {
				hits: Array<{ id: string; snippet: string; turn: number }>
			}
			expect(body.hits).toHaveLength(1)
			expect(body.hits[0]).toMatchObject({
				id: gluten,
				snippet: 'Is your pasta gluten free?',
				turn: 2,
			})
			// A hit never carries the whole transcript.
			expect(JSON.stringify(body)).not.toContain('Table for two')
			expect(JSON.stringify(body)).not.toContain('"transcript"')
		})

		it('also matches the summary', async () => {
			const id = await seedCall({
				summary: 'Asked about catering for 40',
				transcript: turns('Hi', 'Hello'),
			})
			expect(await ids('q=catering')).toEqual([id])
		})

		it('never returns a call past its retention', async () => {
			const kept = await seedCall({
				transcript: turns('refund please', 'ok'),
			})
			await seedCall({
				transcript: turns('refund please', 'ok'),
				transcriptExpiresAt: new Date(NOW - 1000),
			})
			// A call the worker never finished and that is older than 90 days.
			await seedCall({
				transcript: turns('refund please', 'ok'),
				transcriptExpiresAt: null,
				startedAt: new Date(NOW - 100 * DAY),
				endedAt: null,
			})
			// One that was cleared by the purge.
			await seedCall({ transcript: [], summary: 'refund' })
			expect(await ids('q=refund')).toEqual([kept])
		})

		it('filters by date, outcome and place, and pages', async () => {
			const a = await seedCall({
				startedAt: new Date(NOW - 3 * DAY),
				outcome: 'escalated',
				scopeId: 'loc_a',
				transcript: turns('catering', 'ok'),
			})
			const b = await seedCall({
				startedAt: new Date(NOW - 10 * DAY),
				outcome: 'resolved',
				scopeId: 'loc_b',
				transcript: turns('catering', 'ok'),
			})
			expect((await ids('q=catering')).sort()).toEqual([a, b].sort())
			expect(await ids('q=catering&outcome=escalated')).toEqual([a])
			expect(await ids('q=catering&scopeId=loc_b')).toEqual([b])
			const day = (offset: number) =>
				new Date(NOW - offset * DAY).toISOString().slice(0, 10)
			expect(await ids(`q=catering&from=${day(5)}`)).toEqual([a])
			expect(await ids(`q=catering&to=${day(5)}`)).toEqual([b])
			// The end date is inclusive.
			expect(await ids(`q=catering&to=${day(3)}`)).toContain(a)

			const first = (await (await search('q=catering&limit=1')).json()) as {
				hits: Array<{ id: string }>
				nextCursor: string | null
			}
			expect(first.hits.map((hit) => hit.id)).toEqual([a])
			expect(first.nextCursor).toBeTruthy()
			const second = (await (
				await search(`q=catering&limit=1&cursor=${first.nextCursor}`)
			).json()) as { hits: Array<{ id: string }> }
			expect(second.hits.map((hit) => hit.id)).toEqual([b])
		})

		it('rejects a missing or silly search', async () => {
			expect((await search('')).status).toBe(400)
			expect((await search('q=a')).status).toBe(400)
			expect((await search('q=pasta&from=yesterday')).status).toBe(400)
			expect((await search('q=pasta&outcome=nope')).status).toBe(400)
		})

		it('does not search another organization', async () => {
			await seedCall({ transcript: turns('secret catering', 'ok') })
			const intruder = await operatorJwt(
				{ sub: 'user-z', learning: true },
				{ organization: otherOrgId },
			)
			const res = await search('q=catering', intruder)
			expect(((await res.json()) as { hits: unknown[] }).hits).toEqual([])
		})
	})

	describe('summary', () => {
		it('counts answered calls, those resolved without staff and the top unanswered questions', async () => {
			await seedCall({ outcome: 'resolved' })
			await seedCall({ outcome: 'link_sent' })
			await seedCall({ outcome: 'resolved', transferResult: 'answered' })
			await seedCall({ outcome: 'message_taken' })
			await seedCall({ startedAt: new Date(NOW - 20 * DAY) })
			await seedCall({ channel: 'web_test' })
			const db = await getTenantDb(orgId)
			for (const [question, asked] of [
				['Kids menu?', 9],
				['Parking?', 4],
				['Wifi?', 2],
				['Pets?', 1],
			] as const) {
				await db.insert(phoneAgentSuggestions).values({
					kind: 'faq',
					payload: { question, answer: '', askedCount: asked },
					sourceCallIds: [],
					fingerprint: question,
					createdAt: NOW,
					expiresAt: NOW + 30 * DAY,
				})
			}
			const res = await send('/operator/calls/learning-summary', await reader())
			expect(await res.json()).toEqual({
				days: 7,
				answered: 4,
				resolvedWithoutStaff: 2,
				topUnanswered: [
					{ question: 'Kids menu?', askedCount: 9 },
					{ question: 'Parking?', askedCount: 4 },
					{ question: 'Wifi?', askedCount: 2 },
				],
			})
		})
	})

	describe('security', () => {
		const routes = [
			['GET', '/operator/calls/search?q=pasta'],
			['GET', '/operator/calls/suggestions'],
			['GET', '/operator/calls/learning-summary'],
			['PATCH', '/operator/calls/suggestions/abc'],
		] as const

		it('refuses a missing, forged or wrong-scope token on every new route', async () => {
			const forged = await operatorJwt(
				{ sub: 'user-a', learning: true, canEditAgent: true },
				{ secret: 'some-other-secret-1234567890' },
			)
			const wrongScope = await operatorJwt({
				sub: 'user-a',
				learning: true,
				scope: 'mailbox',
			})
			for (const [method, route] of routes) {
				expect((await app.request(route, { method })).status).toBe(401)
				for (const token of [forged, wrongScope]) {
					expect(
						(await send(route, token, method, { status: 'rejected' })).status,
					).toBe(401)
				}
			}
		})

		it('does not exist for an organization without learning (flag off or no transcripts)', async () => {
			await seedCall({ transcript: turns('pasta', 'ok') })
			const off = await operatorJwt({
				sub: 'user-a',
				canUpdate: true,
				canEditAgent: true,
			})
			for (const [method, route] of routes) {
				const res = await send(route, off, method, { status: 'rejected' })
				expect(res.status, `${method} ${route}`).toBe(404)
			}
		})

		it('refuses an organization from another region', async () => {
			vi.mocked(findActiveOrganizationById).mockResolvedValue({
				...orgFor(orgId)!,
				dataRegion: 'ksa',
			})
			for (const [method, route] of routes) {
				const res = await send(route, await editor(), method, {
					status: 'rejected',
				})
				expect(res.status, `${method} ${route}`).toBe(409)
			}
		})
	})
})
