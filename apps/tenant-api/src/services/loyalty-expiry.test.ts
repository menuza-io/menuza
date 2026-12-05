import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MockPushProvider } from '@repo/common/expo-push'
import {
	customerPushDevices,
	customers,
	destroyTenantDb,
	getTenantDb,
	loyaltyAccounts,
	loyaltyExpiryNotices,
	loyaltyLedger,
	loyaltyProgram,
	provisionTenantDb,
} from '@repo/tenant-db'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncEnvFromProcess } from '../lib/secrets.ts'
import { setCustomerPushProvider } from './customer-push.ts'
import {
	resetLoyaltyTickThrottle,
	runLoyaltyExpiry,
	runLoyaltyTickForOrg,
} from './loyalty-expiry-service.ts'
import { adjustPoints, saveProgram } from './loyalty-service.ts'
import {
	cursorAfter,
	cursorFor,
	graceStamp,
	readExpiryCursor,
	saveExpiry,
	writeExpiryCursor,
} from './loyalty-tiers-service.ts'
import { addCalendarMonths } from '@repo/common/loyalty'
import { erasePerson } from './person-erasure-service.ts'

const ORG = 'clw9x0a12000008l00test51'
const flag = vi.hoisted(() => vi.fn())
vi.mock('../lib/loyalty-flag.ts', () => ({ isLoyaltyEnabled: flag }))

const PROGRAM = {
	status: 'active' as const,
	unitLabel: 'points' as const,
	earnMethod: 'visit' as const,
	earnPoints: 1,
	earnPerMinor: 100,
	currency: null,
	minimumSpendMinor: 0,
	timeZone: 'UTC',
	welcomePoints: 0,
}
const at = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d, 12)

describe('points expiry tick', () => {
	let tempDir: string
	let sam: string
	let alex: string
	let provider: MockPushProvider

	const db = () => getTenantDb(ORG)
	const give = async (customerId: string, points: number, now: number) => {
		const result = await adjustPoints(await db(), {
			customerId,
			points,
			reason: 'goodwill',
			idempotencyKey: `k-${customerId}-${now}-${points}`,
			actor: 'op',
			now,
		})
		expect(result.ok).toBe(true)
	}
	const balance = async (customerId: string) => {
		const [row] = await (
			await db()
		)
			.select()
			.from(loyaltyAccounts)
			.where(eq(loyaltyAccounts.customerId, customerId))
		return row?.balance ?? 0
	}
	const expireRows = async () =>
		(await (await db()).select().from(loyaltyLedger)).filter(
			(row) => row.type === 'expire',
		)
	const registerDevice = async (customerId: string, locale = 'en') =>
		(await db()).insert(customerPushDevices).values({
			customerId,
			pushToken: `ExponentPushToken[dev-${customerId}-abcdefgh]`,
			platform: 'ios',
			locale,
		})

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-expiry-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		delete process.env.PUSH_ENABLED
		syncEnvFromProcess()
		flag.mockReset().mockResolvedValue(true)
		resetLoyaltyTickThrottle()
		provider = new MockPushProvider()
		setCustomerPushProvider(provider)
		await provisionTenantDb(ORG)
		const tenant = await db()
		const [a, b] = await tenant
			.insert(customers)
			.values([
				{ name: 'Sam Private', phone: '+15555550111', phoneVerified: true },
				{ name: 'Alex Private', phone: '+15555550112', phoneVerified: true },
			])
			.returning()
		sam = a!.id
		alex = b!.id
		await saveProgram(tenant, PROGRAM, 'op', at(2026, 1, 1))
	})

	afterEach(async () => {
		setCustomerPushProvider(null)
		await destroyTenantDb(ORG).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
		delete process.env.TENANT_DB_DIR
	})

	it('expires only the points past their date, and a replay changes nothing', async () => {
		await give(sam, 10, at(2026, 1, 1))
		await give(sam, 5, at(2026, 4, 1))
		await give(alex, 7, at(2026, 6, 1))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		const now = at(2026, 7, 2)

		const first = await runLoyaltyExpiry(await db(), { now })
		expect(first).toMatchObject({ expiredPoints: 10, expiredCustomers: 1 })
		expect(await balance(sam)).toBe(5)
		expect(await balance(alex)).toBe(7)
		const rows = await expireRows()
		expect(rows).toHaveLength(1)
		expect(rows[0]).toMatchObject({
			customerId: sam,
			points: -10,
			balanceAfter: 5,
			actor: 'system',
			idempotencyKey: `expire:${sam}:${at(2026, 7, 1)}`,
		})

		// The same tick again, then a later one with nothing new due.
		const replay = await runLoyaltyExpiry(await db(), { now })
		expect(replay.expiredPoints).toBe(0)
		await runLoyaltyExpiry(await db(), { now: now + 60_000 })
		expect(await expireRows()).toHaveLength(1)
		expect(await balance(sam)).toBe(5)

		// Next period: the April lot lapses on its own date, once.
		await runLoyaltyExpiry(await db(), { now: at(2026, 10, 2) })
		expect(await balance(sam)).toBe(0)
		expect(await expireRows()).toHaveLength(2)
	})

	it('two overlapping runs expire a period once', async () => {
		await give(sam, 10, at(2026, 1, 1))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		const now = at(2026, 7, 2)
		const tenant = await db()
		await Promise.all([
			runLoyaltyExpiry(tenant, { now }),
			runLoyaltyExpiry(tenant, { now }),
			runLoyaltyExpiry(tenant, { now }),
		])
		expect(await balance(sam)).toBe(0)
		expect(await expireRows()).toHaveLength(1)
	})

	it('uses the oldest points first when spending, so spent points never expire twice', async () => {
		await give(sam, 10, at(2026, 1, 1))
		await give(sam, 5, at(2026, 4, 1))
		await give(sam, -12, at(2026, 5, 1))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		const run = await runLoyaltyExpiry(await db(), { now: at(2026, 7, 2) })
		expect(run.expiredPoints).toBe(0)
		expect(await balance(sam)).toBe(3)
	})

	it('does not expire anything when expiry is switched on, only after a full period', async () => {
		await give(sam, 10, at(2024, 1, 1))
		await saveExpiry(await db(), 6, 'op', at(2026, 6, 1))
		const early = await runLoyaltyExpiry(await db(), { now: at(2026, 7, 2) })
		expect(early.expiredPoints).toBe(0)
		const later = await runLoyaltyExpiry(await db(), { now: at(2026, 12, 2) })
		expect(later.expiredPoints).toBe(10)
	})

	it('does nothing while expiry is off or the program is paused', async () => {
		await give(sam, 10, at(2026, 1, 1))
		const now = at(2027, 1, 1)
		expect((await runLoyaltyExpiry(await db(), { now })).customers).toBe(0)
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		await saveProgram(await db(), { ...PROGRAM, status: 'paused' }, 'op', now)
		expect((await runLoyaltyExpiry(await db(), { now })).customers).toBe(0)
		expect(await balance(sam)).toBe(10)
		await saveProgram(await db(), PROGRAM, 'op', now)
		await saveExpiry(await db(), null, 'op', now)
		expect((await runLoyaltyExpiry(await db(), { now })).customers).toBe(0)
		expect(await balance(sam)).toBe(10)
	})

	it('sends one notice per stage and date through the customer push, with no personal data', async () => {
		await give(sam, 10, at(2026, 1, 15))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		await registerDevice(sam)

		const d30 = at(2026, 6, 20) // 25 days before 15 July
		const first = await runLoyaltyExpiry(await db(), { now: d30 })
		expect(first.notices).toBe(1)
		expect(provider.sent).toHaveLength(1)
		expect(provider.sent[0]).toMatchObject({
			title: 'Your points expire soon',
			body: expect.stringContaining('10 points expire on'),
			data: { kind: 'service', url: '/profile/rewards' },
		})
		// The device token (a random id) is the address; the text carries no personal data.
		expect(
			JSON.stringify([
				provider.sent[0]?.title,
				provider.sent[0]?.body,
				provider.sent[0]?.data,
			]),
		).not.toMatch(/Sam|Private|\+1555/)

		// Replays and later ticks in the same stage send nothing more.
		await runLoyaltyExpiry(await db(), { now: d30 })
		await runLoyaltyExpiry(await db(), { now: d30 + 86_400_000 })
		expect(provider.sent).toHaveLength(1)

		// Within seven days the second stage goes out, once.
		const d7 = at(2026, 7, 10)
		await runLoyaltyExpiry(await db(), { now: d7 })
		await runLoyaltyExpiry(await db(), { now: d7 })
		expect(provider.sent).toHaveLength(2)
		expect(await balance(sam)).toBe(10)
		const keys = (await (await db()).select().from(loyaltyExpiryNotices)).map(
			(row) => row.noticeKey,
		)
		expect(keys.sort()).toEqual([
			`30d:${at(2026, 7, 15)}`,
			`7d:${at(2026, 7, 15)}`,
		])
	})

	it('keeps a notice unclaimed when nothing could be delivered, and uses Arabic for an Arabic device', async () => {
		await give(sam, 10, at(2026, 1, 15))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		const now = at(2026, 7, 10)
		// No device yet: nothing is sent and nothing is claimed.
		const none = await runLoyaltyExpiry(await db(), { now })
		expect(none.notices).toBe(0)
		expect(await (await db()).select().from(loyaltyExpiryNotices)).toHaveLength(
			0,
		)
		await registerDevice(sam, 'ar')
		const sent = await runLoyaltyExpiry(await db(), { now })
		expect(sent.notices).toBe(1)
		expect(provider.sent[0]?.title).toBe('ستنتهي صلاحية نقاطك قريبًا')
	})

	it('erases notices with the person', async () => {
		await give(sam, 10, at(2026, 1, 15))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		await registerDevice(sam)
		await runLoyaltyExpiry(await db(), { now: at(2026, 7, 10) })
		expect(await (await db()).select().from(loyaltyExpiryNotices)).toHaveLength(
			1,
		)
		await erasePerson(await db(), { customerId: sam }, { actorId: 'op' })
		expect(await (await db()).select().from(loyaltyExpiryNotices)).toHaveLength(
			0,
		)
		expect(
			(await (await db()).select().from(loyaltyLedger)).filter(
				(row) => row.customerId === sam,
			),
		).toHaveLength(0)
	})

	it('the regional tick runs nothing unless the flag is on, and at most once an hour', async () => {
		await give(sam, 10, at(2026, 1, 1))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		const now = at(2026, 7, 2)

		flag.mockResolvedValue(false)
		expect((await runLoyaltyTickForOrg(ORG, { now })).customers).toBe(0)
		flag.mockResolvedValue(null)
		expect((await runLoyaltyTickForOrg(ORG, { now })).customers).toBe(0)
		expect(await balance(sam)).toBe(10)

		flag.mockResolvedValue(true)
		expect((await runLoyaltyTickForOrg(ORG, { now })).expiredPoints).toBe(10)
		// Throttled: the same hour again does not even scan.
		expect(
			(await runLoyaltyTickForOrg(ORG, { now: now + 5 * 60_000 })).customers,
		).toBe(0)
		// An hour later it scans again and finds nothing new.
		const later = await runLoyaltyTickForOrg(ORG, { now: now + 61 * 60_000 })
		expect(later.expiredPoints).toBe(0)
		expect(await expireRows()).toHaveLength(1)
	})

	it('shortening the period does not expire points at once', async () => {
		await give(sam, 10, at(2026, 1, 1))
		await saveExpiry(await db(), 24, 'op', at(2025, 1, 1))
		const now = at(2026, 7, 2)
		await saveExpiry(await db(), 3, 'op', now)
		// Everything is older than 3 months, but nothing lapses within 30 days.
		const run = await runLoyaltyExpiry(await db(), { now })
		expect(run.expiredPoints).toBe(0)
		expect(await balance(sam)).toBe(10)
		const soon = await runLoyaltyExpiry(await db(), {
			now: now + 29 * 86_400_000,
		})
		expect(soon.expiredPoints).toBe(0)
		const later = await runLoyaltyExpiry(await db(), {
			now: now + 31 * 86_400_000,
		})
		expect(later.expiredPoints).toBe(10)
		// Lengthening never moves the stamp.
		await saveExpiry(await db(), 6, 'op', now)
		await saveExpiry(await db(), 12, 'op', now + 1)
		const [row] = await (await db()).select().from(loyaltyProgram)
		expect(row?.expiryEnabledAt).toBeLessThan(now + 31 * 86_400_000)
	})

	it('the notice count is what lapses on the date shown, and the newest device sets the language', async () => {
		await give(sam, 4, at(2026, 1, 15))
		await give(sam, 6, at(2026, 1, 20))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		await registerDevice(sam, 'en')
		const tenant = await db()
		await tenant.insert(customerPushDevices).values({
			customerId: sam,
			pushToken: 'ExponentPushToken[newer-abcdefgh]',
			platform: 'ios',
			locale: 'ar',
			lastSeenAt: new Date(Date.now() + 60_000),
		})
		await runLoyaltyExpiry(tenant, { now: at(2026, 7, 10) })
		const message = provider.sent[0]!
		expect(message.title).toBe('ستنتهي صلاحية نقاطك قريبًا')
		// Only the 4 points of the 15 July lot lapse that day.
		expect(message.body).toContain('4')
		expect(message.body).not.toContain('10')
	})

	it('continues a large pass from a cursor and only throttles a finished sweep', async () => {
		await give(sam, 10, at(2026, 1, 1))
		await give(alex, 7, at(2026, 1, 1))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		const now = at(2026, 7, 2)
		const first = await runLoyaltyTickForOrg(ORG, { now, limit: 1 })
		expect(first.customers).toBe(1)
		expect(first.next).not.toBeNull()
		// No hour of waiting: the very next tick resumes after the cursor.
		const second = await runLoyaltyTickForOrg(ORG, {
			now: now + 1000,
			limit: 1,
		})
		expect(second.customers).toBe(1)
		expect(await balance(sam)).toBe(0)
		expect(await balance(alex)).toBe(0)
		expect(await expireRows()).toHaveLength(2)
	})

	it('resumes a capped sweep after a restart (the cursor is stored, not in memory)', async () => {
		await give(sam, 10, at(2026, 1, 1))
		await give(alex, 7, at(2026, 1, 1))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		const now = at(2026, 7, 2)
		await runLoyaltyTickForOrg(ORG, { now, limit: 1 })
		const [row] = await (await db()).select().from(loyaltyProgram)
		expect(row?.expiryCursor).toBeTruthy()
		resetLoyaltyTickThrottle() // a new process
		const second = await runLoyaltyTickForOrg(ORG, {
			now: now + 1000,
			limit: 1,
		})
		expect(second.customers).toBe(1)
		expect(await balance(sam)).toBe(0)
		expect(await balance(alex)).toBe(0)
		// A pass that stops exactly at the cap finds nothing more next time.
		const third = await runLoyaltyTickForOrg(ORG, { now: now + 2000, limit: 1 })
		expect(third.customers).toBe(0)
		const [after] = await (await db()).select().from(loyaltyProgram)
		expect(after?.expiryCursor).toBeNull()
	})

	it('an overlapping or stale pass never rewinds the stored cursor', async () => {
		await give(sam, 10, at(2026, 1, 1))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		const tenant = await db()
		const start = await readExpiryCursor(tenant)
		expect(await writeExpiryCursor(tenant, 'newer', start)).toBe(true)
		// A second pass that started from the same cursor must not overwrite it.
		expect(await writeExpiryCursor(tenant, 'older', start)).toBe(false)
		expect(await readExpiryCursor(tenant)).toBe('newer')
		expect(await writeExpiryCursor(tenant, null, 'newer')).toBe(true)
		expect(await readExpiryCursor(tenant)).toBeUndefined()
	})

	it('a setting saved during a pass makes that pass lose its cursor write', async () => {
		await give(sam, 10, at(2026, 1, 1))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		const tenant = await db()
		const started = await readExpiryCursor(tenant)
		await saveExpiry(tenant, 6, 'op', at(2025, 2, 1)) // a new generation
		const won = await writeExpiryCursor(
			tenant,
			cursorFor(started, 'c500'),
			started,
		)
		expect(won).toBe(false)
		expect(cursorAfter(await readExpiryCursor(tenant))).toBe('')
	})

	it('keeps the old grace stamp only when it still holds under the new period', async () => {
		const DAY = 86_400_000
		// Enabled 31 Jan; shortened to 3 months on 31 Mar 12:00: the old stamp
		// would lapse 30 Apr 00:00, before the 30-day boundary of 30 Apr 12:00.
		await saveExpiry(await db(), 12, 'op', at(2026, 1, 31) - 12 * 3_600_000)
		const now = at(2026, 3, 31)
		await saveExpiry(await db(), 3, 'op', now)
		const [row] = await (await db()).select().from(loyaltyProgram)
		expect(addCalendarMonths(row!.expiryEnabledAt!, 3)).toBeGreaterThanOrEqual(
			now + 30 * DAY,
		)
	})

	it('releases a notice when the provider accepted no ticket', async () => {
		await give(sam, 10, at(2026, 1, 15))
		await saveExpiry(await db(), 6, 'op', at(2025, 1, 1))
		await registerDevice(sam)
		provider.invalidTokens.add(`ExponentPushToken[dev-${sam}-abcdefgh]`)
		const run = await runLoyaltyExpiry(await db(), { now: at(2026, 7, 10) })
		expect(run.notices).toBe(0)
		expect(await (await db()).select().from(loyaltyExpiryNotices)).toHaveLength(
			0,
		)
	})

	it('the shortened-period grace holds even when month arithmetic clamps the day', async () => {
		for (const [y, m, d] of [
			[2026, 5, 1],
			[2026, 12, 1],
			[2027, 3, 2],
			[2026, 7, 2],
		] as const) {
			for (const months of [3, 4, 6, 12]) {
				const now = at(y, m, d)
				const stamp = graceStamp(months, now)
				expect(addCalendarMonths(stamp, months)).toBeGreaterThanOrEqual(
					now + 30 * 86_400_000,
				)
			}
		}
	})

	it('never throws from the tick', async () => {
		flag.mockRejectedValue(new Error('app down'))
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
		await expect(runLoyaltyTickForOrg(ORG)).resolves.toMatchObject({
			expiredPoints: 0,
		})
		spy.mockRestore()
	})
})
