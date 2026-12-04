import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STAFFING_PERMISSIONS as P } from '@repo/staffing'
import {
	shiftRequests,
	shifts,
	staffAuditLog,
	staffHourLimits,
	staffMembers,
} from '@repo/tenant-db'
import {
	at,
	CHI,
	createClockHarness,
	LOC_1,
	ORG_A,
	scheduleFixture,
	type ClockHarness,
	type ScheduleFixture,
} from '../../tests/schedule-harness.ts'
import {
	makeOrg,
	mintStaffToken,
	type TestOrg,
} from '../../tests/staff-harness.ts'

const facts = vi.hoisted(
	() => new Map<string, { name: string; timeZone: string }>(),
)
const orgs = vi.hoisted(() => new Map<string, TestOrg>())

vi.mock('../lib/scope-context.ts', () => ({
	getScopeFacts: vi.fn(
		async (_org: string, scope: string) => facts.get(scope) ?? null,
	),
	resetScopeContextCache: vi.fn(),
}))
vi.mock('../lib/origin.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../lib/origin.ts')>()),
	findActiveOrganizationById: vi.fn(async (id: string) => orgs.get(id) ?? null),
}))

const codes = (view: any) => view.conflicts.map((c: any) => c.code).sort()

// A Monday, which is also the start of the default workweek.
const DAY = '2026-03-02'
const WEEK = '2026-03-02'

describe('hour caps', () => {
	let h: ClockHarness
	let s: ScheduleFixture

	beforeEach(async () => {
		orgs.clear()
		orgs.set(ORG_A, makeOrg(ORG_A))
		facts.clear()
		facts.set(LOC_1, { name: 'Downtown', timeZone: CHI })
		h = await createClockHarness([ORG_A])
		s = scheduleFixture(h)
		h.setClock(at('2026-02-20', '12:00'))
	})
	afterEach(async () => {
		await h.cleanup()
	})

	const capScope = () =>
		s.setPolicy(LOC_1, {
			hourCaps: { dailyMinutes: 480, weeklyMinutes: 2880 },
		})

	async function staffRequest(
		method: string,
		path: string,
		grants: readonly string[],
		body?: unknown,
		scopeIds: readonly string[] | null = null,
	) {
		const token = await mintStaffToken({
			orgId: ORG_A,
			scope: 'staff',
			grants,
			scopeIds,
		})
		const response = await h.app.request(`/operator/staff${path}`, {
			method,
			headers: {
				'content-type': 'application/json',
				Authorization: `Bearer ${token}`,
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		})
		return { status: response.status, body: await response.json() }
	}

	it('a scope policy with a daily cap warns on the shift that passes it', async () => {
		await capScope()
		const { staffId } = await s.staff()
		const morning = await s.shift({
			staffId,
			date: DAY,
			start: '08:00',
			end: '16:00',
		})
		expect(codes(morning)).toEqual([])
		const ninth = await s.shift({
			staffId,
			date: DAY,
			start: '17:00',
			end: '18:00',
		})
		expect(codes(ninth)).toEqual(['daily_hours_cap'])
		expect(ninth.conflicts[0]).toMatchObject({
			code: 'daily_hours_cap',
			detail: { capMinutes: 480, scheduledMinutes: 540 },
		})
		// A warning: the shift was written.
		expect(ninth.id).toBeTruthy()
	})

	it('a scope without caps never warns', async () => {
		const { staffId } = await s.staff()
		await s.shift({ staffId, date: DAY, start: '06:00', end: '18:00' })
		const week = await s.get(`/week?scopeId=${LOC_1}&date=${DAY}`)
		expect(week.body.shifts.flatMap(codes)).toEqual([])
	})

	it('a person limit replaces the scope cap and is audited', async () => {
		await capScope()
		const { staffId } = await s.staff()
		const set = await staffRequest(
			'PUT',
			`/${staffId}/hour-limits`,
			[P.READ_STAFF, P.UPDATE_STAFF],
			{ dailyMinutes: 360, weeklyMinutes: 1800 },
		)
		expect(set.status).toBe(200)
		expect(set.body.limits).toEqual({ dailyMinutes: 360, weeklyMinutes: 1800 })
		const read = await staffRequest('GET', `/${staffId}/hour-limits`, [
			P.READ_STAFF,
		])
		expect(read.body.limits).toEqual({ dailyMinutes: 360, weeklyMinutes: 1800 })

		// 7 hours is under the scope's 8 but over the person's 6.
		const over = await s.shift({
			staffId,
			date: DAY,
			start: '09:00',
			end: '16:00',
		})
		expect(over.conflicts[0]).toMatchObject({
			code: 'daily_hours_cap',
			detail: { capMinutes: 360, scheduledMinutes: 420 },
		})

		// Clearing one limit goes back to the scope's cap for it.
		const cleared = await staffRequest(
			'PUT',
			`/${staffId}/hour-limits`,
			[P.READ_STAFF, P.UPDATE_STAFF],
			{ dailyMinutes: null },
		)
		expect(cleared.body.limits).toEqual({
			dailyMinutes: null,
			weeklyMinutes: 1800,
		})

		const db = await h.db(ORG_A)
		const rows = await db
			.select()
			.from(staffAuditLog)
			.where(eq(staffAuditLog.action, 'staff.hour_limits.updated'))
		expect(rows).toHaveLength(2)
		const [stored] = await db
			.select()
			.from(staffHourLimits)
			.where(eq(staffHourLimits.staffId, staffId))
		expect(stored).toMatchObject({
			dailyCapMinutes: null,
			weeklyCapMinutes: 1800,
		})
	})

	it('validates hour limits and needs the roster grants', async () => {
		const { staffId } = await s.staff()
		const grants = [P.READ_STAFF, P.UPDATE_STAFF]
		expect(
			(await staffRequest('PUT', `/${staffId}/hour-limits`, grants, {})).status,
		).toBe(400)
		expect(
			(
				await staffRequest('PUT', `/${staffId}/hour-limits`, grants, {
					dailyMinutes: 5,
				})
			).status,
		).toBe(400)
		expect(
			(
				await staffRequest('PUT', `/${staffId}/hour-limits`, grants, {
					dailyMinutes: 480,
					followsRamadan: true,
				})
			).status,
		).toBe(400)
		// Read-only may read but not write.
		expect(
			(
				await staffRequest('PUT', `/${staffId}/hour-limits`, [P.READ_STAFF], {
					dailyMinutes: 480,
				})
			).status,
		).toBe(403)
		expect(
			(await staffRequest('GET', `/${staffId}/hour-limits`, [P.READ_STAFF]))
				.status,
		).toBe(200)
		expect(
			(await staffRequest('GET', `/${staffId}/hour-limits`, [])).status,
		).toBe(403)
	})

	describe('publishing', () => {
		async function overCapWeek() {
			await capScope()
			const { staffId } = await s.staff()
			await s.shift({ staffId, date: DAY, start: '08:00', end: '16:00' })
			await s.shift({ staffId, date: DAY, start: '17:00', end: '18:00' })
			return staffId
		}
		const publish = (body: Record<string, unknown>) =>
			s.send('POST', '/publish', {
				scopeId: LOC_1,
				weekStart: WEEK,
				notifyMode: 'nobody',
				...body,
			})

		it('lists every breach and publishes nothing without a reason', async () => {
			const staffId = await overCapWeek()
			const refused = await publish({})
			expect(refused.status).toBe(409)
			expect(refused.body.error).toBe('hour_caps_exceeded')
			expect(refused.body.total).toBe(1)
			expect(refused.body.breaches).toEqual([
				expect.objectContaining({
					staffId,
					kind: 'daily',
					date: DAY,
					capMinutes: 480,
					scheduledMinutes: 540,
				}),
			])
			const week = await s.get(`/week?scopeId=${LOC_1}&date=${DAY}`)
			expect(week.body.shifts.map((shift: any) => shift.state)).toEqual([
				'draft',
				'draft',
			])
		})

		it('publishes with a reason, and audits the reason and the count', async () => {
			await overCapWeek()
			const published = await publish({ capReason: 'Covering a sick call' })
			expect(published.status).toBe(200)
			const db = await h.db(ORG_A)
			const [entry] = await db
				.select()
				.from(staffAuditLog)
				.where(eq(staffAuditLog.action, 'schedule.week.published'))
			expect(entry!.changes).toMatchObject({
				capBreaches: 1,
				capReason: 'Covering a sick call',
			})
		})

		it('refuses a blank reason', async () => {
			await overCapWeek()
			expect((await publish({ capReason: '   ' })).status).toBe(400)
		})

		it('ignores the hours of a leaver, whose draft becomes an open shift', async () => {
			const staffId = await overCapWeek()
			await (
				await h.db(ORG_A)
			)
				.update(staffMembers)
				.set({ status: 'terminated' })
				.where(eq(staffMembers.id, staffId))
			expect((await publish({})).status).toBe(200)
		})

		it('still counts the unchanged published shifts of a leaver', async () => {
			const staffId = await overCapWeek()
			expect((await publish({ capReason: 'Sick call' })).status).toBe(200)
			await (
				await h.db(ORG_A)
			)
				.update(staffMembers)
				.set({ status: 'terminated' })
				.where(eq(staffMembers.id, staffId))
			const again = await publish({ notifyMode: 'everyone' })
			expect(again.status).toBe(409)
			expect(again.body.error).toBe('hour_caps_exceeded')
		})

		it('a week under the caps publishes as before', async () => {
			await capScope()
			const { staffId } = await s.staff()
			await s.shift({ staffId, date: DAY, start: '08:00', end: '16:00' })
			const published = await publish({})
			expect(published.status).toBe(200)
			const db = await h.db(ORG_A)
			const [entry] = await db
				.select()
				.from(staffAuditLog)
				.where(eq(staffAuditLog.action, 'schedule.week.published'))
			expect(entry!.changes).not.toHaveProperty('capBreaches')
		})
	})

	describe('approving a cover', () => {
		async function coverSetup() {
			await capScope()
			const ana = await s.staff({ firstName: 'Ana' })
			const ben = await s.staff({ firstName: 'Ben' })
			const anaShift = await s.shift({
				staffId: ana.staffId,
				date: DAY,
				start: '18:00',
				end: '22:00',
			})
			// Ben already works a full 8 hour day.
			const benShift = await s.shift({
				staffId: ben.staffId,
				date: DAY,
				start: '08:00',
				end: '16:00',
			})
			expect(
				(
					await s.send('POST', '/publish', {
						scopeId: LOC_1,
						weekStart: WEEK,
						notifyMode: 'nobody',
					})
				).status,
			).toBe(200)
			const created = await s.send('POST', '/requests', {
				kind: 'cover',
				shiftId: anaShift.id,
				requesterStaffId: ana.staffId,
				targetStaffId: ben.staffId,
			})
			expect(created.status).toBe(201)
			return {
				ana,
				ben,
				anaShift,
				benShift,
				requestId: created.body.request.id as string,
			}
		}
		const decide = (id: string, body: Record<string, unknown> = {}) =>
			s.send('POST', `/requests/${id}/decision`, {
				decision: 'approve',
				...body,
			})

		it('refuses an approval that takes the new holder over a cap', async () => {
			const { ben, anaShift, requestId } = await coverSetup()
			const refused = await decide(requestId)
			expect(refused.status).toBe(409)
			expect(refused.body.error).toBe('hour_caps_exceeded')
			expect(refused.body.breaches).toEqual([
				expect.objectContaining({
					staffId: ben.staffId,
					shiftId: anaShift.id,
					kind: 'daily',
					capMinutes: 480,
					scheduledMinutes: 720,
				}),
			])
			// Nothing was written: the request is still pending and the shift is
			// still Ana's.
			const db = await h.db(ORG_A)
			const [request] = await db
				.select()
				.from(shiftRequests)
				.where(eq(shiftRequests.id, requestId))
			expect(request).toMatchObject({
				status: 'pending',
				appliedPublicationId: null,
			})
			const [row] = await db
				.select()
				.from(shifts)
				.where(eq(shifts.id, anaShift.id))
			expect(row!.staffId).not.toBe(ben.staffId)
			expect(row!.draftPatch).toBeNull()
		})

		it('approves with a reason and audits it', async () => {
			const { ben, anaShift, requestId } = await coverSetup()
			const approved = await decide(requestId, {
				capReason: 'Nobody else is free',
			})
			expect(approved.status).toBe(200)
			const db = await h.db(ORG_A)
			const [row] = await db
				.select()
				.from(shifts)
				.where(eq(shifts.id, anaShift.id))
			expect(row!.staffId).toBe(ben.staffId)
			const [entry] = await db
				.select()
				.from(staffAuditLog)
				.where(eq(staffAuditLog.action, 'schedule.cover.approved'))
			expect(entry!.changes).toMatchObject({
				capBreaches: 1,
				capReason: 'Nobody else is free',
			})
		})

		it('catches a cap crossed by the other, later shift of the new holder', async () => {
			await capScope()
			const ana = await s.staff({ firstName: 'Ana' })
			const ben = await s.staff({ firstName: 'Ben' })
			// The covered shift starts before Ben's own, so Ben's own shift is the
			// one that crosses the 8 hour cap.
			const anaShift = await s.shift({
				staffId: ana.staffId,
				date: DAY,
				start: '06:00',
				end: '10:00',
			})
			await s.shift({
				staffId: ben.staffId,
				date: DAY,
				start: '12:00',
				end: '20:00',
			})
			expect(
				(
					await s.send('POST', '/publish', {
						scopeId: LOC_1,
						weekStart: WEEK,
						notifyMode: 'nobody',
						capReason: 'setup',
					})
				).status,
			).toBe(200)
			const created = await s.send('POST', '/requests', {
				kind: 'cover',
				shiftId: anaShift.id,
				requesterStaffId: ana.staffId,
				targetStaffId: ben.staffId,
			})
			const refused = await decide(created.body.request.id as string)
			expect(refused.status).toBe(409)
			expect(refused.body.error).toBe('hour_caps_exceeded')
			expect(refused.body.breaches[0]).toMatchObject({
				staffId: ben.staffId,
				kind: 'daily',
				scheduledMinutes: 720,
			})
		})

		it('a rejection never asks for a reason', async () => {
			const { requestId } = await coverSetup()
			const rejected = await s.send('POST', `/requests/${requestId}/decision`, {
				decision: 'reject',
			})
			expect(rejected.status).toBe(200)
		})

		it('an approval under the caps needs no reason', async () => {
			const { ben, requestId, benShift } = await coverSetup()
			// Shorten Ben's own shift so the cover fits.
			const edited = await s.send('PATCH', `/shifts/${benShift.id}`, {
				startTime: '12:00',
				endTime: '16:00',
			})
			expect(edited.status).toBe(200)
			const approved = await decide(requestId)
			expect(approved.status).toBe(200)
			const db = await h.db(ORG_A)
			const [entry] = await db
				.select()
				.from(staffAuditLog)
				.where(eq(staffAuditLog.action, 'schedule.cover.approved'))
			expect(entry!.changes).not.toHaveProperty('capBreaches')
			void ben
		})
	})
})
