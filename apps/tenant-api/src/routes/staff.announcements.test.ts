import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	staffAnnouncementReads,
	staffAnnouncements,
	staffAuditLog,
	staffMembers,
} from '@repo/tenant-db'
import {
	at,
	CHI,
	createClockHarness,
	LOC_1,
	LOC_2,
	ORG_A,
	ORG_B,
	scheduleFixture,
	type ClockHarness,
	type ScheduleFixture,
} from '../../tests/schedule-harness.ts'
import {
	ADMIN_GRANTS,
	makeOrg,
	mintStaffToken,
	READ_ONLY_GRANTS,
	type TestOrg,
} from '../../tests/staff-harness.ts'
import { resetRateLimits } from '../lib/rate-limit.ts'
import { hasScope } from '../lib/scope-context.ts'
import { kioskDeps } from './kiosk.ts'
import { scheduleLinkDeps } from './schedule-link.ts'
import { ensureScheduleLink } from '../services/schedule-link-service.ts'

const facts = vi.hoisted(
	() => new Map<string, { name: string; timeZone: string }>(),
)
const orgs = vi.hoisted(() => new Map<string, TestOrg>())

vi.mock('../lib/scope-context.ts', () => ({
	getScopeFacts: vi.fn(
		async (_org: string, scope: string) => facts.get(scope) ?? null,
	),
	getStaffingFeatures: vi.fn(async () => ({
		features: {
			enabled: true,
			timeclock: true,
			scheduling: true,
			hiring: false,
		},
		dataRegion: 'us',
	})),
	hasScope: vi.fn(async (_org: string, scope: string) => facts.has(scope)),
	resetScopeContextCache: vi.fn(),
}))
vi.mock('../lib/origin.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../lib/origin.ts')>()),
	findActiveOrganizationById: vi.fn(async (id: string) => orgs.get(id) ?? null),
}))

const DAY = 24 * 60 * 60 * 1000
const NOW = at('2026-03-02', '12:00')

describe('announcements to staff', () => {
	let h: ClockHarness
	let s: ScheduleFixture
	const originalPunchNow = kioskDeps.punch.now

	beforeEach(async () => {
		orgs.clear()
		orgs.set(ORG_A, makeOrg(ORG_A))
		orgs.set(ORG_B, makeOrg(ORG_B))
		facts.clear()
		facts.set(LOC_1, { name: 'Main', timeZone: CHI })
		facts.set(LOC_2, { name: 'Second', timeZone: CHI })
		resetRateLimits()
		h = await createClockHarness([ORG_A, ORG_B])
		s = scheduleFixture(h)
		h.setClock(NOW)
		scheduleLinkDeps.now = () => h.clock.now
		kioskDeps.punch.now = () => h.clock.now
	})
	afterEach(async () => {
		scheduleLinkDeps.now = () => Date.now()
		kioskDeps.punch.now = originalPunchNow
		await h.cleanup()
	})

	async function staffCall(
		method: string,
		path: string,
		options: {
			body?: unknown
			grants?: readonly string[]
			scopeIds?: readonly string[] | null
			orgId?: string
			token?: string | null
			impersonated?: boolean
		} = {},
	) {
		const headers: Record<string, string> = {}
		if (options.token !== null) {
			const token =
				options.token ??
				(await mintStaffToken({
					orgId: options.orgId ?? ORG_A,
					scope: 'staff',
					grants: options.grants ?? ADMIN_GRANTS,
					scopeIds: options.scopeIds === undefined ? null : options.scopeIds,
					impersonated: options.impersonated,
				}))
			headers.Authorization = `Bearer ${token}`
		}
		let body: string | undefined
		if (options.body !== undefined) {
			body = JSON.stringify(options.body)
			headers['content-type'] = 'application/json'
		}
		const response = await h.app.request(`/operator/staff${path}`, {
			method,
			headers,
			body,
		})
		const raw = await response.text()
		return {
			status: response.status,
			body: raw ? (JSON.parse(raw) as any) : null,
			raw,
		}
	}

	async function linkCall(
		method: string,
		path: string,
		token: string,
		body?: unknown,
	) {
		const headers: Record<string, string> = {
			Authorization: `Bearer ${token}`,
		}
		if (body !== undefined) headers['content-type'] = 'application/json'
		const response = await h.app.request(`/schedule-link${path}`, {
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
		})
		const raw = await response.text()
		return {
			status: response.status,
			body: raw ? (JSON.parse(raw) as any) : null,
			raw,
		}
	}

	async function linkFor(staffId: string, org = ORG_A) {
		return (
			await ensureScheduleLink(await h.db(org), org, staffId, h.clock.now)
		).token
	}

	const create = (
		body: Record<string, unknown> = {},
		options: Parameters<typeof staffCall>[2] = {},
	) =>
		staffCall('POST', '/announcements', {
			...options,
			body: {
				title: 'Meeting',
				body: 'Team meeting on Friday',
				audience: 'everyone',
				expiresAt: NOW + 7 * DAY,
				...body,
			},
		})

	describe('manager routes', () => {
		it('creates, lists, shows who read and withdraws', async () => {
			const ana = await s.staff({ firstName: 'Ana' })
			await s.staff({ firstName: 'Ben' })
			const made = await create()
			expect(made.status).toBe(201)
			expect(made.body.announcement).toMatchObject({
				title: 'Meeting',
				state: 'live',
				recipients: 2,
				read: 0,
			})
			const id = made.body.announcement.id

			const got = await linkCall(
				'POST',
				'/me/announcements/read',
				await linkFor(ana.staffId),
				{ announcementId: id },
			)
			expect(got.status).toBe(200)

			const list = await staffCall('GET', '/announcements')
			expect(list.body.announcements).toHaveLength(1)
			expect(list.body.announcements[0].read).toBe(1)

			const detail = await staffCall('GET', `/announcements/${id}`)
			// Who has not read it comes first.
			expect(detail.body.recipients.map((p: any) => p.firstName)).toEqual([
				'Ben',
				'Ana',
			])
			expect(detail.body.recipients[1].source).toBe('schedule')

			const withdrawn = await staffCall('POST', `/announcements/${id}/withdraw`)
			expect(withdrawn.status).toBe(200)
			expect(withdrawn.body.announcement.state).toBe('withdrawn')
			expect(
				(await staffCall('POST', `/announcements/${id}/withdraw`)).status,
			).toBe(409)
			expect(
				(await staffCall('GET', '/announcements')).body.announcements,
			).toHaveLength(0)
			const all = await staffCall('GET', '/announcements?includeExpired=true')
			expect(all.body.announcements).toHaveLength(1)
			// The reads stay after a withdrawal.
			const db = await h.db(ORG_A)
			expect(await db.select().from(staffAnnouncementReads)).toHaveLength(1)
		})

		it('validates the words, the audience and the expiry', async () => {
			const bad: Array<[Record<string, unknown>, number, string?]> = [
				[{ title: '   ' }, 400],
				[{ body: '!!!' }, 400],
				[{ audience: 'position' }, 400],
				[{ audience: 'everyone', audienceId: 'x' }, 400],
				[{ audience: 'nobody' }, 400],
				[{ extra: 1 }, 400],
				[{ expiresAt: NOW - 1 }, 422, 'expiry_in_the_past'],
				[{ expiresAt: NOW + 91 * DAY }, 422, 'expiry_too_far'],
				[{ startsAt: NOW + 8 * DAY }, 422, 'starts_after_expiry'],
				[
					{ audience: 'position', audienceId: 'no-such-position' },
					422,
					'unknown_position',
				],
				[
					{ audience: 'scope', audienceId: 'no-such-scope' },
					422,
					'unknown_scope',
				],
			]
			for (const [patch, status, code] of bad) {
				const response = await create(patch)
				expect(response.status, JSON.stringify(patch)).toBe(status)
				if (code) expect(response.body.error).toBe(code)
			}
			const db = await h.db(ORG_A)
			expect(await db.select().from(staffAnnouncements)).toHaveLength(0)
		})

		it('does not refuse a workplace when the scope lookup itself fails', async () => {
			vi.mocked(hasScope).mockResolvedValueOnce(null)
			const made = await create({ audience: 'scope', audienceId: LOC_1 })
			expect(made.status).toBe(201)
		})

		it('caps how many announcements are live at once', async () => {
			for (let i = 0; i < 50; i++) {
				expect((await create({ title: `Note ${i}` })).status).toBe(201)
			}
			const over = await create({ title: 'One too many' })
			expect(over.status).toBe(409)
			expect(over.body.error).toBe('too_many_active')
		})

		it('keeps the words as text and audits ids, not the words', async () => {
			const made = await create({
				title: '<img src=x onerror=alert(1)>',
				body: 'Secret plan <b>now</b>',
			})
			expect(made.status).toBe(201)
			expect(made.body.announcement.title).toBe('<img src=x onerror=alert(1)>')
			const db = await h.db(ORG_A)
			const audit = await db
				.select()
				.from(staffAuditLog)
				.where(eq(staffAuditLog.action, 'announcement.created'))
			expect(audit).toHaveLength(1)
			expect(JSON.stringify(audit[0])).not.toContain('Secret plan')
		})

		it('refuses a missing, read-only, impersonated or other-organization token', async () => {
			expect(
				(await staffCall('GET', '/announcements', { token: null })).status,
			).toBe(401)
			expect((await create({}, { grants: READ_ONLY_GRANTS })).status).toBe(403)
			expect((await create({}, { impersonated: true })).status).toBe(403)
			const made = await create()
			// Read-only reads, but cannot withdraw.
			const readOnly = await staffCall('GET', '/announcements', {
				grants: READ_ONLY_GRANTS,
			})
			expect(readOnly.body.announcements).toHaveLength(1)
			expect(
				(
					await staffCall(
						'POST',
						`/announcements/${made.body.announcement.id}/withdraw`,
						{ grants: READ_ONLY_GRANTS },
					)
				).status,
			).toBe(403)
			// Another organization has its own database and sees none of it.
			const other = await staffCall('GET', '/announcements', { orgId: ORG_B })
			expect(other.body.announcements).toEqual([])
			expect(
				(
					await staffCall(
						'GET',
						`/announcements/${made.body.announcement.id}`,
						{
							orgId: ORG_B,
						},
					)
				).status,
			).toBe(404)
		})

		it('limits a scoped token to its own scopes', async () => {
			const scoped = { scopeIds: [LOC_1] }
			// Everyone and position announcements reach across places.
			expect((await create({}, scoped)).status).toBe(403)
			expect((await create({}, scoped)).body.error).toBe(
				'unrestricted_scope_required',
			)
			const own = await create({ audience: 'scope', audienceId: LOC_1 }, scoped)
			expect(own.status).toBe(201)
			const other = await create(
				{ audience: 'scope', audienceId: LOC_2 },
				scoped,
			)
			expect(other.status).toBe(403)
			expect(other.body.error).toBe('scope_out_of_scope')

			const everyone = await create()
			const second = await create({ audience: 'scope', audienceId: LOC_2 })
			const list = await staffCall('GET', '/announcements', scoped)
			expect(list.body.announcements.map((a: any) => a.id)).toEqual([
				own.body.announcement.id,
			])
			for (const id of [
				everyone.body.announcement.id,
				second.body.announcement.id,
			]) {
				expect(
					(await staffCall('GET', `/announcements/${id}`, scoped)).status,
				).toBe(404)
				expect(
					(await staffCall('POST', `/announcements/${id}/withdraw`, scoped))
						.status,
				).toBe(404)
			}
		})

		it('keeps the own history of a limited token in the list window', async () => {
			const own = await create(
				{ audience: 'scope', audienceId: LOC_1 },
				{ scopeIds: [LOC_1] },
			)
			const db = await h.db(ORG_A)
			// Many newer notices for another workplace must not push it out.
			await db.insert(staffAnnouncements).values(
				Array.from({ length: 210 }, (_, i) => ({
					title: `Other ${i}`,
					body: 'Other words',
					audience: 'scope' as const,
					audienceId: LOC_2,
					startsAt: NOW - DAY,
					expiresAt: NOW - 1000,
					createdBy: 'operator-2',
					createdAt: NOW + 1000 + i,
				})),
			)
			const list = await staffCall(
				'GET',
				'/announcements?includeExpired=true',
				{ scopeIds: [LOC_1] },
			)
			expect(list.body.announcements.map((a: any) => a.id)).toEqual([
				own.body.announcement.id,
			])
		})

		it('counts only active staff in the audience', async () => {
			const ana = await s.staff({ scopeIds: [LOC_1] })
			await s.staff({ scopeIds: [LOC_2] })
			const gone = await s.staff({ scopeIds: [LOC_1] })
			await (
				await h.db(ORG_A)
			)
				.update(staffMembers)
				.set({ status: 'terminated' })
				.where(eq(staffMembers.id, gone.staffId))
			const made = await create({ audience: 'scope', audienceId: LOC_1 })
			expect(made.body.announcement.recipients).toBe(1)
			const position = await create({
				audience: 'position',
				audienceId: ana.positionIds[0],
			})
			// Only active people who hold that position.
			expect(position.body.announcement.recipients).toBe(1)
		})
	})

	describe('what a person sees', () => {
		it('shows nothing to a person who is not active, matching the counts', async () => {
			const ana = await s.staff({ scopeIds: [LOC_1] })
			await create()
			await (
				await h.db(ORG_A)
			)
				.update(staffMembers)
				.set({ status: 'on_leave' })
				.where(eq(staffMembers.id, ana.staffId))
			const token = await linkFor(ana.staffId)
			const mine = await linkCall('GET', '/me/announcements', token)
			expect(mine.status).toBe(200)
			expect(mine.body.announcements).toEqual([])
		})

		it('shows only live announcements meant for them, and records Got it once', async () => {
			const ana = await s.staff({ scopeIds: [LOC_1] })
			const ben = await s.staff({ scopeIds: [LOC_2] })
			const everyone = await create({ title: 'All hands' })
			await create({ title: 'Main only', audience: 'scope', audienceId: LOC_1 })
			await create({
				title: 'Second only',
				audience: 'scope',
				audienceId: LOC_2,
			})
			await create({ title: 'Later', startsAt: NOW + DAY })
			const withdrawn = await create({ title: 'Taken down' })
			await staffCall(
				'POST',
				`/announcements/${withdrawn.body.announcement.id}/withdraw`,
			)
			const anaToken = await linkFor(ana.staffId)
			const mine = await linkCall('GET', '/me/announcements', anaToken)
			expect(mine.status).toBe(200)
			expect(mine.body.announcements.map((a: any) => a.title).sort()).toEqual([
				'All hands',
				'Main only',
			])
			// Nobody else's reads, no audience ids, no recipient counts.
			expect(mine.raw).not.toContain('audienceId')
			expect(mine.raw).not.toContain('recipients')

			const id = everyone.body.announcement.id
			const first = await linkCall('POST', '/me/announcements/read', anaToken, {
				announcementId: id,
			})
			expect(first.status).toBe(200)
			h.advance(60_000)
			const again = await linkCall('POST', '/me/announcements/read', anaToken, {
				announcementId: id,
			})
			expect(again.body.readAt).toBe(first.body.readAt)
			const db = await h.db(ORG_A)
			expect(await db.select().from(staffAnnouncementReads)).toHaveLength(1)
			const after = await linkCall('GET', '/me/announcements', anaToken)
			expect(
				after.body.announcements.find((a: any) => a.id === id).readAt,
			).toBe(first.body.readAt)
			const benList = await linkCall(
				'GET',
				'/me/announcements',
				await linkFor(ben.staffId),
			)
			expect(
				benList.body.announcements.find((a: any) => a.id === id).readAt,
			).toBeNull()
			const audit = await db
				.select()
				.from(staffAuditLog)
				.where(eq(staffAuditLog.action, 'announcement.read'))
			expect(audit).toHaveLength(1)
			expect(audit[0]!.actorKind).toBe('staff_link')
		})

		it('treats an announcement that is not theirs, has expired or is unknown as missing', async () => {
			const ana = await s.staff({ scopeIds: [LOC_1] })
			const token = await linkFor(ana.staffId)
			const other = await create({ audience: 'scope', audienceId: LOC_2 })
			const soon = await create({ expiresAt: NOW + 1000 })
			for (const announcementId of [
				other.body.announcement.id,
				'no-such-announcement',
			]) {
				const response = await linkCall(
					'POST',
					'/me/announcements/read',
					token,
					{ announcementId },
				)
				expect(response.status, announcementId).toBe(404)
			}
			expect(
				(
					await linkCall('POST', '/me/announcements/read', token, {
						announcementId: 'x'.repeat(65),
					})
				).status,
			).toBe(400)
			h.advance(2000)
			expect(
				(
					await linkCall('POST', '/me/announcements/read', token, {
						announcementId: soon.body.announcement.id,
					})
				).status,
			).toBe(404)
			expect(
				(
					await linkCall('POST', '/me/announcements/read', token, {
						announcementId: other.body.announcement.id,
						extra: true,
					})
				).status,
			).toBe(400)
			const db = await h.db(ORG_A)
			expect(await db.select().from(staffAnnouncementReads)).toHaveLength(0)
		})

		it('refuses a missing or operator token', async () => {
			const operator = await mintStaffToken({ scope: 'schedule' })
			for (const token of ['nonsense', operator]) {
				expect((await linkCall('GET', '/me/announcements', token)).status).toBe(
					401,
				)
				expect(
					(
						await linkCall('POST', '/me/announcements/read', token, {
							announcementId: 'x',
						})
					).status,
				).toBe(401)
			}
		})
	})
})
