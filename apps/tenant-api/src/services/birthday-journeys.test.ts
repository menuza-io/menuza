import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
	customers,
	destroyTenantDb,
	journeyRuns,
	getTenantDb,
	marketingJourneys,
	marketingTriggerEmissions,
	provisionTenantDb,
	type TenantDatabase,
} from '@repo/tenant-db'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runBirthdayJourneys } from './birthday-journeys.ts'
import { evaluateAndSpawnTriggers } from './journey-service.ts'
import {
	claimEmission,
	EMISSION_CLAIM_STALE_MS,
	EMISSION_MAX_ATTEMPTS,
	TRIGGER_BATCH,
	settleEmission,
} from './trigger-emissions.ts'

const STARTED = {
	success: true,
	spawnedCount: 1,
	runs: [{ journeyId: 'j', runId: 'r', workflowInstanceId: 'wf-1' }],
}

vi.mock('./journey-service.ts', () => ({
	evaluateAndSpawnTriggers: vi.fn(),
}))

const ORG = 'clw9x0a12000008l00bday03'
// 3 March 2027 10:00 UTC: seven days before a 10 March birthday.
const TEN_AM = Date.UTC(2027, 2, 3, 10)

describe('birthday journeys', () => {
	let dir: string
	let db: TenantDatabase
	let journeyId: string

	beforeEach(async () => {
		vi.mocked(evaluateAndSpawnTriggers).mockClear()
		vi.mocked(evaluateAndSpawnTriggers).mockReset()
		vi.mocked(evaluateAndSpawnTriggers).mockResolvedValue(STARTED as never)
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-bday-'))
		process.env.TENANT_DB_DIR = dir
		await provisionTenantDb(ORG)
		db = await getTenantDb(ORG)
		const [journey] = await db
			.insert(marketingJourneys)
			.values({
				name: 'Birthday',
				triggerType: 'birthday_coming_up',
				status: 'active',
				triggerConfig: { daysBefore: 7, timeZone: 'UTC' },
			})
			.returning()
		journeyId = journey!.id
	})

	afterEach(async () => {
		await destroyTenantDb(ORG).catch(() => {})
		fs.rmSync(dir, { recursive: true, force: true })
		delete process.env.TENANT_DB_DIR
	})

	async function guest(birthMonthDay: string | null, phone: string) {
		const [row] = await db
			.insert(customers)
			.values({ name: 'Guest', phone, birthMonthDay })
			.returning()
		return row!.id
	}

	it('starts the journey once, N days before, from 10:00 local', async () => {
		const id = await guest('03-10', '+15550000001')
		await guest(null, '+15550000002')
		await guest('07-04', '+15550000003')

		expect(
			await runBirthdayJourneys(ORG, { now: TEN_AM - 60 * 60 * 1000 }),
		).toEqual({ started: 0 })
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM })).toEqual({
			started: 1,
		})
		expect(evaluateAndSpawnTriggers).toHaveBeenCalledWith(
			ORG,
			'birthday_coming_up',
			id,
			undefined,
			{ birthdayYear: 2027 },
			{ journeyId },
		)
		// A later pass the same day, and the catch-up day, start nothing.
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM + 1000 })).toEqual({
			started: 0,
		})
		expect(
			await runBirthdayJourneys(ORG, { now: TEN_AM + 24 * 3600 * 1000 }),
		).toEqual({ started: 0 })
		const rows = await db.select().from(marketingTriggerEmissions).all()
		expect(rows).toHaveLength(1)
		expect(rows[0]).toMatchObject({ status: 'fired', ref: `2027:${journeyId}` })
	})

	it('catches up the next day when the pass was down', async () => {
		await guest('03-10', '+15550000001')
		const nextDay = Date.UTC(2027, 2, 4, 3)
		expect(await runBirthdayJourneys(ORG, { now: nextDay })).toEqual({
			started: 1,
		})
	})

	it('releases the claim when starting fails, so the next pass retries', async () => {
		await guest('03-10', '+15550000001')
		vi.mocked(evaluateAndSpawnTriggers).mockRejectedValueOnce(new Error('x'))
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM })).toEqual({
			started: 0,
		})
		const [row] = await db.select().from(marketingTriggerEmissions).all()
		expect(row).toMatchObject({ status: 'pending', claimedAt: 0, attempts: 1 })
		// Nothing about the guest is logged.
		expect(JSON.stringify(errors.mock.calls)).not.toContain('03-10')
		errors.mockRestore()
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM + 1000 })).toEqual({
			started: 1,
		})
	})

	it('stops retrying a guest whose start keeps throwing', async () => {
		await guest('03-10', '+15550000001')
		vi.mocked(evaluateAndSpawnTriggers).mockRejectedValue(new Error('x'))
		const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
		for (let i = 0; i < EMISSION_MAX_ATTEMPTS + 3; i += 1) {
			await runBirthdayJourneys(ORG, { now: TEN_AM + i * 1000 })
		}
		errors.mockRestore()
		expect(evaluateAndSpawnTriggers).toHaveBeenCalledTimes(
			EMISSION_MAX_ATTEMPTS,
		)
	})

	it('does not fire when nothing was started (journey paused after the lookup)', async () => {
		await guest('03-10', '+15550000001')
		vi.mocked(evaluateAndSpawnTriggers).mockResolvedValueOnce({
			success: true,
			spawnedCount: 0,
			runs: [],
		} as never)
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM })).toEqual({
			started: 0,
		})
		// Resumed within the window: the guest is still enrolled.
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM + 1000 })).toEqual({
			started: 1,
		})
	})

	it('treats an accepted run that failed later as started, not as a refusal', async () => {
		await guest('03-10', '+15550000001')
		vi.mocked(evaluateAndSpawnTriggers).mockImplementationOnce((async (
			_orgId: string,
			_trigger: string,
			customerId: string,
		) => {
			const [run] = await db
				.insert(journeyRuns)
				.values({
					journeyId,
					customerId,
					triggerEvent: 'birthday_coming_up',
					status: 'failed',
					errorMessage: 'step failed',
				})
				.returning()
			return {
				success: true,
				spawnedCount: 1,
				runs: [{ journeyId, runId: run!.id, workflowInstanceId: 'wf-1' }],
			}
		}) as never)
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM })).toEqual({
			started: 1,
		})
		expect(
			(await db.select().from(marketingTriggerEmissions).all())[0]?.status,
		).toBe('fired')
	})

	it('does not look at guests it already started on a later pass', async () => {
		await guest('03-10', '+15550000001')
		await runBirthdayJourneys(ORG, { now: TEN_AM })
		vi.mocked(evaluateAndSpawnTriggers).mockClear()
		await runBirthdayJourneys(ORG, { now: TEN_AM + 1000 })
		expect(evaluateAndSpawnTriggers).not.toHaveBeenCalled()
	})

	it('runs in UTC when the stored time zone is blank', async () => {
		await db
			.update(marketingJourneys)
			.set({ triggerConfig: { daysBefore: 7, timeZone: '' } })
		await guest('03-10', '+15550000001')
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM })).toEqual({
			started: 1,
		})
	})

	it('ignores paused journeys', async () => {
		await guest('03-10', '+15550000001')
		await db.update(marketingJourneys).set({ status: 'paused' })
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM })).toEqual({
			started: 0,
		})
		expect(evaluateAndSpawnTriggers).not.toHaveBeenCalled()
	})

	it('uses the journey time zone for 10:00 local', async () => {
		await db
			.update(marketingJourneys)
			.set({ triggerConfig: { daysBefore: 7, timeZone: 'Asia/Riyadh' } })
		await guest('03-10', '+15550000001')
		// 10:00 UTC is 13:00 in Riyadh: due. 06:00 UTC is 09:00 there: not yet.
		expect(
			await runBirthdayJourneys(ORG, { now: Date.UTC(2027, 2, 3, 6) }),
		).toEqual({ started: 0 })
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM })).toEqual({
			started: 1,
		})
	})

	// What evaluateAndSpawnTriggers leaves behind when the worker refuses: a run
	// row carrying an error message.
	function refuseOnce() {
		vi.mocked(evaluateAndSpawnTriggers).mockImplementationOnce((async (
			_orgId: string,
			_trigger: string,
			customerId: string,
		) => {
			const [run] = await db
				.insert(journeyRuns)
				.values({
					journeyId,
					customerId,
					triggerEvent: 'birthday_coming_up',
					status: 'running',
					errorMessage: 'Workflow worker returned status 503',
				})
				.returning()
			return {
				success: true,
				spawnedCount: 1,
				runs: [{ journeyId, runId: run!.id }],
			}
		}) as never)
	}

	it('closes the refused run and keeps the claim, then retries once it is stale', async () => {
		await guest('03-10', '+15550000001')
		refuseOnce()
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM })).toEqual({
			started: 0,
		})
		const [row] = await db.select().from(marketingTriggerEmissions).all()
		expect(row?.status).toBe('pending')
		// The refused run does not hang as `running`.
		const [run] = await db.select().from(journeyRuns).all()
		expect(run?.status).toBe('failed')
		// Too soon: a fresh claim is not retaken.
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM + 1000 })).toEqual({
			started: 0,
		})
		expect(evaluateAndSpawnTriggers).toHaveBeenCalledTimes(1)
		// Stale: retaken, and this time the worker accepts it.
		expect(
			await runBirthdayJourneys(ORG, {
				now: TEN_AM + EMISSION_CLAIM_STALE_MS + 1000,
			}),
		).toEqual({ started: 1 })
	})

	it('gives up after a few refused attempts', async () => {
		const id = await guest('03-10', '+15550000001')
		const emission = { customerId: id, trigger: 'birthday_coming_up', ref: 'r' }
		let at = 1_000_000
		for (let i = 0; i < EMISSION_MAX_ATTEMPTS; i += 1) {
			expect(await claimEmission(db, emission, at)).toBe(true)
			at += EMISSION_CLAIM_STALE_MS + 1
		}
		expect(await claimEmission(db, emission, at)).toBe(false)
	})

	it('a refusing worker cannot make one pass claim the whole window', async () => {
		await db.insert(customers).values(
			Array.from({ length: TRIGGER_BATCH * 3 }, (_, i) => ({
				name: 'Due',
				phone: `+1557${String(i).padStart(7, '0')}`,
				birthMonthDay: '03-10',
			})),
		)
		vi.mocked(evaluateAndSpawnTriggers).mockImplementation((async (
			_orgId: string,
			_trigger: string,
			customerId: string,
		) => {
			const [run] = await db
				.insert(journeyRuns)
				.values({
					journeyId,
					customerId,
					triggerEvent: 'birthday_coming_up',
					status: 'running',
					errorMessage: 'down',
				})
				.returning()
			return {
				success: true,
				spawnedCount: 1,
				runs: [{ journeyId, runId: run!.id }],
			}
		}) as never)
		await runBirthdayJourneys(ORG, { now: TEN_AM })
		expect(evaluateAndSpawnTriggers).toHaveBeenCalledTimes(TRIGGER_BATCH)
	})

	it('finds a due guest behind a crowd of guests who are not due', async () => {
		// 03-11 is in the prefilter but not due on 3 March: more of them than a
		// single window holds.
		await db.insert(customers).values(
			Array.from({ length: 1100 }, (_, i) => ({
				name: 'Crowd',
				phone: `+1556${String(i).padStart(7, '0')}`,
				birthMonthDay: '03-11',
			})),
		)
		await guest('03-10', '+15550000001')
		expect(await runBirthdayJourneys(ORG, { now: TEN_AM })).toEqual({
			started: 1,
		})
	})

	it('a pass whose claim went stale cannot settle the claim another pass retook', async () => {
		const id = await guest('03-10', '+15550000001')
		const emission = { customerId: id, trigger: 'birthday_coming_up', ref: 'r' }
		const t0 = 1_000_000
		expect(await claimEmission(db, emission, t0)).toBe(true)
		const later = t0 + EMISSION_CLAIM_STALE_MS + 1
		expect(await claimEmission(db, emission, later)).toBe(true)
		// The first pass wakes up and tries to release then fire: both no-ops.
		await settleEmission(db, emission, false, t0)
		await settleEmission(db, emission, true, t0)
		const [row] = await db.select().from(marketingTriggerEmissions).all()
		expect(row).toMatchObject({ status: 'pending', claimedAt: later })
		await settleEmission(db, emission, true, later)
		expect(
			(await db.select().from(marketingTriggerEmissions).all())[0]?.status,
		).toBe('fired')
	})
})
