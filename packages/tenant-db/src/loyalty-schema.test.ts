import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as schema from './schema.ts'
import {
	customers,
	loyaltyAccounts,
	loyaltyErasureWindow,
	loyaltyExpiryNotices,
	loyaltyLedger,
	loyaltyProgram,
	loyaltyReferralCodes,
	loyaltyReferralSettings,
	loyaltyReferrals,
	loyaltyRedemptions,
	loyaltyRewards,
	loyaltyTiers,
} from './schema.ts'

async function rejectsWith(promise: PromiseLike<unknown>, pattern: RegExp) {
	let error: unknown
	try {
		await promise
	} catch (caught) {
		error = caught
	}
	expect(error, 'expected the statement to be rejected').toBeDefined()
	const messages: string[] = []
	for (
		let e = error;
		e instanceof Error;
		e = (e as { cause?: unknown }).cause
	) {
		messages.push(e.message)
	}
	expect(messages.join(' | ')).toMatch(pattern)
}

describe('loyalty schema', () => {
	let tempDir: string
	let client: ReturnType<typeof createClient>
	let db: ReturnType<typeof drizzle<typeof schema>>

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-db-loyalty-'))
		client = createClient({ url: `file:${path.join(tempDir, 'test.db')}` })
		db = drizzle(client, { schema })
		const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
		await migrate(db, { migrationsFolder: path.join(pkgRoot, 'drizzle') })
		await db.run(sql`PRAGMA foreign_keys = ON`)
		await db
			.insert(customers)
			.values({ id: 'c1', name: 'A', phone: '+15550001' })
	})

	afterEach(() => {
		client.close()
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it('creates the loyalty tables', async () => {
		const tables = await db.all<{ name: string }>(
			sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'loyalty%' ORDER BY name`,
		)
		expect(tables.map((t) => t.name)).toEqual([
			'loyalty_accounts',
			'loyalty_erasure_window',
			'loyalty_expiry_notices',
			'loyalty_ledger',
			'loyalty_program',
			'loyalty_promotions',
			'loyalty_redemptions',
			'loyalty_referral_codes',
			'loyalty_referral_settings',
			'loyalty_referrals',
			'loyalty_rewards',
			'loyalty_tiers',
		])
	})

	it('allows only the one default program row', async () => {
		await db.insert(loyaltyProgram).values({})
		const [row] = await db.select().from(loyaltyProgram)
		expect(row).toMatchObject({
			id: 'default',
			status: 'paused',
			unitLabel: 'points',
		})
		await rejectsWith(
			db.insert(loyaltyProgram).values({ id: 'second' }),
			/CHECK|constraint/i,
		)
		await rejectsWith(
			db
				.update(loyaltyProgram)
				.set({ status: 'live' as 'active' })
				.where(eq(loyaltyProgram.id, 'default')),
			/CHECK|constraint/i,
		)
	})

	it('refuses a negative balance', async () => {
		await rejectsWith(
			db.insert(loyaltyAccounts).values({ customerId: 'c1', balance: -1 }),
			/CHECK|constraint/i,
		)
	})

	it('refuses a zero-point ledger row and a repeated idempotency key', async () => {
		const row = {
			customerId: 'c1',
			type: 'adjustment' as const,
			points: 5,
			balanceAfter: 5,
			reason: 'goodwill' as const,
			idempotencyKey: 'k1',
			actor: 'u1',
		}
		await rejectsWith(
			db.insert(loyaltyLedger).values({ ...row, points: 0 }),
			/CHECK|constraint/i,
		)
		await db.insert(loyaltyLedger).values(row)
		await rejectsWith(
			db.insert(loyaltyLedger).values(row),
			/UNIQUE|constraint/i,
		)
	})

	it('keeps the ledger append-only, except inside the erasure window', async () => {
		await db.insert(loyaltyLedger).values({
			customerId: 'c1',
			type: 'adjustment',
			points: 5,
			balanceAfter: 5,
			idempotencyKey: 'k1',
			actor: 'u1',
		})
		await rejectsWith(
			db.update(loyaltyLedger).set({ points: 9 }),
			/append-only/,
		)
		await rejectsWith(db.delete(loyaltyLedger), /append-only/)
		await db.insert(loyaltyErasureWindow).values({ id: 'erasing' })
		await db.delete(loyaltyLedger)
		expect(await db.select().from(loyaltyLedger)).toHaveLength(0)
	})

	it('refuses a negative balance_after or lifetime_earned', async () => {
		await rejectsWith(
			db
				.insert(loyaltyAccounts)
				.values({ customerId: 'c1', lifetimeEarned: -1 }),
			/CHECK|constraint/i,
		)
		await rejectsWith(
			db.insert(loyaltyLedger).values({
				customerId: 'c1',
				type: 'adjustment',
				points: -5,
				balanceAfter: -5,
				idempotencyKey: 'k2',
				actor: 'u1',
			}),
			/CHECK|constraint/i,
		)
	})

	it('removes the account and ledger with the customer', async () => {
		await db.insert(loyaltyAccounts).values({ customerId: 'c1', balance: 5 })
		await db.insert(loyaltyLedger).values({
			customerId: 'c1',
			type: 'adjustment',
			points: 5,
			balanceAfter: 5,
			idempotencyKey: 'k1',
			actor: 'u1',
		})
		await db.insert(loyaltyErasureWindow).values({ id: 'erasing' })
		await db.delete(customers).where(eq(customers.id, 'c1'))
		expect(await db.select().from(loyaltyAccounts)).toHaveLength(0)
		expect(await db.select().from(loyaltyLedger)).toHaveLength(0)
	})

	it('accepts earn and welcome rows but no other type', async () => {
		const row = {
			customerId: 'c1',
			points: 5,
			balanceAfter: 5,
			actor: 'system',
		}
		await db.insert(loyaltyLedger).values({
			...row,
			type: 'earn',
			source: 'shop_order',
			sourceRef: 'o1',
			idempotencyKey: 'earn:shop_order:o1',
		})
		await db
			.insert(loyaltyLedger)
			.values({ ...row, type: 'welcome', idempotencyKey: 'welcome:c1' })
		await rejectsWith(
			db.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('x', 'c1', 'refund', 1, 1, 'k9', 'u')`,
			),
			/CHECK|constraint/i,
		)
	})

	it('allows one visit row per customer per day, and any number without a day', async () => {
		const row = {
			customerId: 'c1',
			type: 'earn' as const,
			points: 1,
			balanceAfter: 1,
			actor: 'system',
		}
		await db
			.insert(loyaltyLedger)
			.values({ ...row, earnDay: '2026-06-01', idempotencyKey: 'a' })
		await rejectsWith(
			db
				.insert(loyaltyLedger)
				.values({ ...row, earnDay: '2026-06-01', idempotencyKey: 'b' }),
			/UNIQUE|constraint/i,
		)
		await db
			.insert(loyaltyLedger)
			.values({ ...row, earnDay: '2026-06-02', idempotencyKey: 'c' })
		await db.insert(loyaltyLedger).values({ ...row, idempotencyKey: 'd' })
		await db.insert(loyaltyLedger).values({ ...row, idempotencyKey: 'e' })
	})

	it('bounds the earning rule columns', async () => {
		const base = { id: 'default' as const }
		for (const bad of [
			{ earnMethod: 'items' as never },
			{ earnPoints: 0 },
			{ earnPoints: 100_001 },
			{ earnPerMinor: 0 },
			{ minimumSpendMinor: -1 },
			{ welcomePoints: -1 },
			{ welcomePoints: 100_001 },
		]) {
			await rejectsWith(
				db.insert(loyaltyProgram).values({ ...base, ...bad }),
				/CHECK|constraint/i,
			)
		}
		await db.insert(loyaltyProgram).values(base)
		const [row] = await db.select().from(loyaltyProgram)
		expect(row).toMatchObject({
			earnMethod: 'spend',
			earnPoints: 1,
			earnPerMinor: 100,
			currency: null,
			minimumSpendMinor: 0,
			timeZone: 'UTC',
			welcomePoints: 0,
		})
	})

	it('keeps slice 1 rows and the append-only triggers across migration 0031', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-db-loyalty-up-'))
		const upgraded = createClient({ url: `file:${path.join(dir, 'up.db')}` })
		try {
			const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
			// A copy of the migrations whose journal stops before 0031: apply it,
			// add slice 1 data, then let the real 0031 run over that data.
			const copy = path.join(dir, 'drizzle')
			fs.cpSync(path.join(pkgRoot, 'drizzle'), copy, { recursive: true })
			const journalPath = path.join(copy, 'meta', '_journal.json')
			const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
			const entries = journal.entries as { tag: string }[]
			fs.writeFileSync(
				journalPath,
				JSON.stringify({
					...journal,
					entries: entries.filter((e) => e.tag < '0031_loyalty_earning'),
				}),
			)
			const old = drizzle(upgraded)
			await migrate(old, { migrationsFolder: copy })
			await old.run(sql`PRAGMA foreign_keys = ON`)
			await old.run(
				sql`INSERT INTO customers (id, name, phone) VALUES ('c1', 'A', '+1555')`,
			)
			await old.run(
				sql`INSERT INTO loyalty_program (id, status, unit_label) VALUES ('default', 'active', 'stars')`,
			)
			await old.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l1', 'c1', 'adjustment', 5, 5, 'k1', 'u1')`,
			)
			fs.writeFileSync(journalPath, JSON.stringify(journal))
			await migrate(old, { migrationsFolder: copy })
			expect(await old.all(sql`SELECT * FROM loyalty_program`)).toMatchObject([
				{ status: 'active', unit_label: 'stars', earn_method: 'spend' },
			])
			expect(await old.all(sql`SELECT * FROM loyalty_ledger`)).toMatchObject([
				{ id: 'l1', points: 5, source: null, earn_day: null },
			])
			await rejectsWith(
				old.run(sql`UPDATE loyalty_ledger SET points = 9`),
				/append-only/,
			)
			await rejectsWith(old.run(sql`DELETE FROM loyalty_ledger`), /append-only/)
		} finally {
			upgraded.close()
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})
	it('accepts redemption ledger types and bounds a reward', async () => {
		const row = { customerId: 'c1', points: 5, balanceAfter: 5, actor: 'u1' }
		await db.insert(loyaltyLedger).values({
			...row,
			points: -5,
			balanceAfter: 0,
			type: 'redeem_hold',
			source: 'reward',
			sourceRef: 'r1',
			idempotencyKey: 'redeem:r1:hold',
		})
		await db.insert(loyaltyLedger).values({
			...row,
			type: 'redeem_release',
			idempotencyKey: 'redeem:r1:release',
		})
		for (const bad of [
			{ pointsCost: 0 },
			{ pointsCost: 10_000_001 },
			{ pointsCost: 1.5 },
		]) {
			await rejectsWith(
				db.insert(loyaltyRewards).values({ name: 'Free drink', ...bad }),
				/CHECK|constraint/i,
			)
		}
		for (const cost of [1, 10_000_000]) {
			await db
				.insert(loyaltyRewards)
				.values({ name: `ok ${cost}`, pointsCost: cost })
		}
		await rejectsWith(
			db.run(
				sql`INSERT INTO loyalty_rewards (id, name, points_cost, status) VALUES ('x', 'n', 5, 'deleted')`,
			),
			/CHECK|constraint/i,
		)
	})

	it('decides a redemption once and never deletes it outside erasure', async () => {
		await db
			.insert(loyaltyRewards)
			.values({ id: 'r1', name: 'Free drink', pointsCost: 5 })
		const base = {
			id: 'd1',
			customerId: 'c1',
			rewardId: 'r1',
			rewardName: 'Free drink',
			points: 5,
			initiator: 'operator' as const,
			idempotencyKey: 'k-red-1',
			createdBy: 'u1',
		}
		await db.insert(loyaltyRedemptions).values(base)
		await rejectsWith(
			db.insert(loyaltyRedemptions).values({ ...base, id: 'd2' }),
			/UNIQUE|constraint/i,
		)
		// A row cannot start decided.
		await rejectsWith(
			db.insert(loyaltyRedemptions).values({
				...base,
				id: 'd3',
				idempotencyKey: 'k-red-3',
				state: 'confirmed',
			}),
			/starts held/,
		)
		await db
			.insert(customers)
			.values({ id: 'c2', name: 'B', phone: '+15550002' })
		const decision = {
			state: 'confirmed' as const,
			decidedBy: 'u2',
			decidedAt: 5,
		}
		// Nothing but the decision may change, even in an otherwise valid one.
		for (const change of [
			{ points: 1 },
			{ customerId: 'c2' },
			{ rewardName: 'Other' },
			{ initiator: 'member' as const },
		]) {
			await rejectsWith(
				db.update(loyaltyRedemptions).set({ ...decision, ...change }),
				/decided once/,
			)
		}
		// Staying held, or deciding without who and when, is refused.
		await rejectsWith(
			db.update(loyaltyRedemptions).set({ state: 'held', decidedBy: 'u2' }),
			/decided once/,
		)
		await rejectsWith(
			db.update(loyaltyRedemptions).set({ state: 'cancelled' }),
			/decided once/,
		)
		await db
			.update(loyaltyRedemptions)
			.set({ state: 'confirmed', decidedBy: 'u2', decidedAt: 5 })
		// Decided: it never moves again.
		await rejectsWith(
			db.update(loyaltyRedemptions).set({ state: 'cancelled' }),
			/decided once/,
		)
		await rejectsWith(db.delete(loyaltyRedemptions), /never deleted/)
		await db.insert(loyaltyErasureWindow).values({ id: 'erasing' })
		await db.delete(loyaltyRedemptions)
		expect(await db.select().from(loyaltyRedemptions)).toHaveLength(0)
	})

	it('refuses a reward to be removed while redemptions name it', async () => {
		await db
			.insert(loyaltyRewards)
			.values({ id: 'r1', name: 'Free drink', pointsCost: 5 })
		await db.insert(loyaltyRedemptions).values({
			customerId: 'c1',
			rewardId: 'r1',
			rewardName: 'Free drink',
			points: 5,
			initiator: 'member',
			idempotencyKey: 'k-red-2',
			createdBy: 'u1',
		})
		await rejectsWith(db.delete(loyaltyRewards), /FOREIGN|constraint/i)
	})

	it('keeps slice 2 rows and every trigger across migration 0032', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-db-loyalty-r-'))
		const upgraded = createClient({ url: `file:${path.join(dir, 'up.db')}` })
		try {
			const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
			const copy = path.join(dir, 'drizzle')
			fs.cpSync(path.join(pkgRoot, 'drizzle'), copy, { recursive: true })
			const journalPath = path.join(copy, 'meta', '_journal.json')
			const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
			const entries = journal.entries as { tag: string }[]
			fs.writeFileSync(
				journalPath,
				JSON.stringify({
					...journal,
					entries: entries.filter((e) => e.tag < '0032_loyalty_rewards'),
				}),
			)
			const old = drizzle(upgraded)
			await migrate(old, { migrationsFolder: copy })
			await old.run(sql`PRAGMA foreign_keys = ON`)
			await old.run(
				sql`INSERT INTO customers (id, name, phone) VALUES ('c1', 'A', '+1555')`,
			)
			await old.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, source, source_ref, earn_day, idempotency_key, actor) VALUES ('l1', 'c1', 'earn', 5, 5, 'shop_order', 'o1', '2026-06-01', 'k1', 'system')`,
			)
			fs.writeFileSync(journalPath, JSON.stringify(journal))
			await migrate(old, { migrationsFolder: copy })
			expect(await old.all(sql`SELECT * FROM loyalty_ledger`)).toMatchObject([
				{
					id: 'l1',
					type: 'earn',
					source: 'shop_order',
					earn_day: '2026-06-01',
				},
			])
			// The widened type CHECK is live after the upgrade.
			await old.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l3', 'c1', 'redeem_hold', -1, 4, 'redeem:x:hold', 'u')`,
			)
			await rejectsWith(
				old.run(sql`UPDATE loyalty_ledger SET points = 9`),
				/append-only/,
			)
			await rejectsWith(old.run(sql`DELETE FROM loyalty_ledger`), /append-only/)
			// The one-visit-per-day index survived the rebuild too.
			await rejectsWith(
				old.run(
					sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, earn_day, idempotency_key, actor) VALUES ('l2', 'c1', 'earn', 1, 6, '2026-06-01', 'k2', 'system')`,
				),
				/UNIQUE|constraint/i,
			)
		} finally {
			upgraded.close()
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})
	it('accepts the expire ledger type and keeps the ledger append-only', async () => {
		await db.insert(loyaltyLedger).values({
			customerId: 'c1',
			type: 'expire',
			points: -3,
			balanceAfter: 2,
			idempotencyKey: 'expire:c1:1',
			actor: 'system',
		})
		await rejectsWith(
			db.update(loyaltyLedger).set({ points: -1 }),
			/append-only/,
		)
		await rejectsWith(db.delete(loyaltyLedger), /append-only/)
	})

	it('bounds the expiry period', async () => {
		for (const bad of [2, 61, 6.5]) {
			await rejectsWith(
				db.insert(loyaltyProgram).values({ id: 'default', expiryMonths: bad }),
				/CHECK|constraint/i,
			)
		}
		await db
			.insert(loyaltyProgram)
			.values({ id: 'default', expiryMonths: 12, expiryEnabledAt: 5 })
		const [row] = await db.select().from(loyaltyProgram)
		expect(row).toMatchObject({ expiryMonths: 12, expiryEnabledAt: 5 })
	})

	it('bounds tiers: thresholds, multipliers, unique names, at most four', async () => {
		const tier = (name: string, threshold: number, multiplierBp = 10_000) => ({
			name,
			threshold,
			multiplierBp,
		})
		for (const bad of [
			tier('A', 0),
			tier('A', 1.5),
			tier('A', 1_000_000_001),
			tier('A', 1, 9_999),
			tier('A', 1, 50_001),
			tier('', 1),
			tier('x'.repeat(41), 1),
		]) {
			await rejectsWith(
				db.insert(loyaltyTiers).values(bad),
				/CHECK|constraint/i,
			)
		}
		await db.insert(loyaltyTiers).values(tier('Silver', 100, 15_000))
		await rejectsWith(
			db.insert(loyaltyTiers).values(tier('SILVER', 200)),
			/UNIQUE|constraint/i,
		)
		await rejectsWith(
			db.insert(loyaltyTiers).values(tier('Other', 100)),
			/UNIQUE|constraint/i,
		)
		await db.insert(loyaltyTiers).values(tier('B', 200))
		await db.insert(loyaltyTiers).values(tier('C', 300))
		await db.insert(loyaltyTiers).values(tier('D', 400))
		await rejectsWith(
			db.insert(loyaltyTiers).values(tier('E', 500)),
			/at most 4 tiers/,
		)
	})

	it('deletes expiry notices with the customer', async () => {
		await db
			.insert(loyaltyExpiryNotices)
			.values({ customerId: 'c1', noticeKey: '7d:1' })
		await rejectsWith(
			db
				.insert(loyaltyExpiryNotices)
				.values({ customerId: 'c1', noticeKey: '7d:1' }),
			/UNIQUE|constraint|PRIMARY/i,
		)
		await db.delete(customers).where(eq(customers.id, 'c1'))
		expect(await db.select().from(loyaltyExpiryNotices)).toHaveLength(0)
	})

	it('keeps program and ledger rows and the append-only triggers across migration 0033', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-db-loyalty-33-'))
		const upgraded = createClient({ url: `file:${path.join(dir, 'up.db')}` })
		try {
			const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
			const copy = path.join(dir, 'drizzle')
			fs.cpSync(path.join(pkgRoot, 'drizzle'), copy, { recursive: true })
			const journalPath = path.join(copy, 'meta', '_journal.json')
			const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
			const entries = journal.entries as { tag: string }[]
			fs.writeFileSync(
				journalPath,
				JSON.stringify({
					...journal,
					entries: entries.filter((e) => e.tag < '0033_loyalty_tiers_expiry'),
				}),
			)
			const old = drizzle(upgraded)
			await migrate(old, { migrationsFolder: copy })
			await old.run(sql`PRAGMA foreign_keys = ON`)
			await old.run(
				sql`INSERT INTO customers (id, name, phone) VALUES ('c1', 'A', '+1555')`,
			)
			await old.run(
				sql`INSERT INTO loyalty_program (id, status, unit_label, welcome_points) VALUES ('default', 'active', 'stars', 7)`,
			)
			await old.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l1', 'c1', 'redeem_hold', -5, 0, 'k1', 'u1')`,
			)
			fs.writeFileSync(journalPath, JSON.stringify(journal))
			await migrate(old, { migrationsFolder: copy })
			expect(await old.all(sql`SELECT * FROM loyalty_program`)).toMatchObject([
				{
					status: 'active',
					unit_label: 'stars',
					welcome_points: 7,
					expiry_months: null,
					expiry_enabled_at: null,
				},
			])
			expect(await old.all(sql`SELECT * FROM loyalty_ledger`)).toMatchObject([
				{ id: 'l1', type: 'redeem_hold', points: -5 },
			])
			await old.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l2', 'c1', 'expire', -1, 0, 'k2', 'system')`,
			)
			await rejectsWith(
				old.run(sql`UPDATE loyalty_ledger SET points = 9`),
				/append-only/,
			)
			await rejectsWith(old.run(sql`DELETE FROM loyalty_ledger`), /append-only/)
		} finally {
			upgraded.close()
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})
	it('keeps referrals to one referrer per friend, never a customer themselves', async () => {
		await db.insert(customers).values({ id: 'c2', name: 'B', phone: '+1556' })
		await rejectsWith(
			db
				.insert(loyaltyReferrals)
				.values({ referrerCustomerId: 'c1', refereeCustomerId: 'c1' }),
			/CHECK|constraint/i,
		)
		await db
			.insert(loyaltyReferrals)
			.values({ referrerCustomerId: 'c1', refereeCustomerId: 'c2' })
		await rejectsWith(
			db
				.insert(loyaltyReferrals)
				.values({ referrerCustomerId: 'c2', refereeCustomerId: 'c2' }),
			/CHECK|constraint|UNIQUE/i,
		)
		await db.insert(customers).values({ id: 'c3', name: 'C', phone: '+1557' })
		await rejectsWith(
			db
				.insert(loyaltyReferrals)
				.values({ referrerCustomerId: 'c3', refereeCustomerId: 'c2' }),
			/UNIQUE|constraint/i,
		)
		await rejectsWith(
			db.insert(loyaltyReferrals).values({
				referrerCustomerId: 'c3',
				refereeCustomerId: 'c1',
				status: 'void' as 'pending',
			}),
			/CHECK|constraint/i,
		)
	})

	it('holds one unique code per customer and one settings row', async () => {
		await db
			.insert(loyaltyReferralCodes)
			.values({ customerId: 'c1', code: 'ABCD2345' })
		await db.insert(customers).values({ id: 'c2', name: 'B', phone: '+1556' })
		await rejectsWith(
			db
				.insert(loyaltyReferralCodes)
				.values({ customerId: 'c2', code: 'ABCD2345' }),
			/UNIQUE|constraint/i,
		)
		await rejectsWith(
			db
				.insert(loyaltyReferralCodes)
				.values({ customerId: 'c2', code: 'SHORT' }),
			/CHECK|constraint/i,
		)
		await db.insert(loyaltyReferralSettings).values({ referrerPoints: 5 })
		await rejectsWith(
			db.insert(loyaltyReferralSettings).values({ id: 'x' }),
			/CHECK|constraint/i,
		)
		await rejectsWith(
			db.update(loyaltyReferralSettings).set({ refereePoints: 100_001 }),
			/CHECK|constraint/i,
		)
	})

	it('deletes referral rows and codes with either customer', async () => {
		await db.insert(customers).values({ id: 'c2', name: 'B', phone: '+1556' })
		await db.insert(customers).values({ id: 'c3', name: 'C', phone: '+1557' })
		await db
			.insert(loyaltyReferralCodes)
			.values({ customerId: 'c1', code: 'ABCD2345' })
		await db
			.insert(loyaltyReferrals)
			.values({ referrerCustomerId: 'c1', refereeCustomerId: 'c2' })
		// The friend side.
		await db.delete(customers).where(eq(customers.id, 'c2'))
		expect(await db.select().from(loyaltyReferrals)).toHaveLength(0)
		// The referrer side, with a fresh referral.
		await db
			.insert(loyaltyReferrals)
			.values({ referrerCustomerId: 'c1', refereeCustomerId: 'c3' })
		expect(await db.select().from(loyaltyReferrals)).toHaveLength(1)
		await db.delete(customers).where(eq(customers.id, 'c1'))
		expect(await db.select().from(loyaltyReferrals)).toHaveLength(0)
		expect(await db.select().from(loyaltyReferralCodes)).toHaveLength(0)
	})

	it('refuses a referrer past 100 friends', async () => {
		const friends = Array.from({ length: 101 }, (_, i) => ({
			id: `f${i}`,
			name: `F${i}`,
			phone: `+1558${String(i).padStart(4, '0')}`,
		}))
		await db.insert(customers).values(friends)
		for (const friend of friends.slice(0, 100)) {
			await db
				.insert(loyaltyReferrals)
				.values({ referrerCustomerId: 'c1', refereeCustomerId: friend.id })
		}
		await rejectsWith(
			db
				.insert(loyaltyReferrals)
				.values({ referrerCustomerId: 'c1', refereeCustomerId: 'f100' }),
			/referrer at limit/,
		)
	})

	it('widens the ledger type and keeps the append-only triggers across migration 0034', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-db-loyalty-34-'))
		const upgraded = createClient({ url: `file:${path.join(dir, 'up.db')}` })
		try {
			const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
			const copy = path.join(dir, 'drizzle')
			fs.cpSync(path.join(pkgRoot, 'drizzle'), copy, { recursive: true })
			const journalPath = path.join(copy, 'meta', '_journal.json')
			const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
			const entries = journal.entries as { tag: string }[]
			fs.writeFileSync(
				journalPath,
				JSON.stringify({
					...journal,
					entries: entries.filter((e) => e.tag < '0034_loyalty_referrals'),
				}),
			)
			const old = drizzle(upgraded)
			await migrate(old, { migrationsFolder: copy })
			await old.run(sql`PRAGMA foreign_keys = ON`)
			await old.run(
				sql`INSERT INTO customers (id, name, phone) VALUES ('c1', 'A', '+1555')`,
			)
			await old.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l1', 'c1', 'welcome', 5, 5, 'k1', 'system')`,
			)
			await rejectsWith(
				old.run(
					sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l0', 'c1', 'referral', 5, 10, 'k0', 'system')`,
				),
				/CHECK|constraint/i,
			)
			fs.writeFileSync(journalPath, JSON.stringify(journal))
			await migrate(old, { migrationsFolder: copy })
			expect(await old.all(sql`SELECT * FROM loyalty_ledger`)).toMatchObject([
				{ id: 'l1', type: 'welcome', points: 5 },
			])
			await old.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l2', 'c1', 'referral', 5, 10, 'k2', 'system')`,
			)
			await rejectsWith(
				old.run(sql`UPDATE loyalty_ledger SET points = 9`),
				/append-only/,
			)
			await rejectsWith(old.run(sql`DELETE FROM loyalty_ledger`), /append-only/)
		} finally {
			upgraded.close()
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})
})

describe('loyalty ledger rebuilds', () => {
	it('has no table that references loyalty_ledger as a foreign-key parent', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-db-loyalty-fk-'))
		const client = createClient({ url: `file:${path.join(dir, 'fk.db')}` })
		try {
			const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
			const db = drizzle(client)
			await migrate(db, { migrationsFolder: path.join(pkgRoot, 'drizzle') })
			const tables = await db.all<{ name: string }>(
				sql`SELECT name FROM sqlite_master WHERE type = 'table'`,
			)
			const parents: string[] = []
			for (const { name } of tables) {
				const fks = await db.all<{ table: string }>(
					sql.raw(`PRAGMA foreign_key_list('${name}')`),
				)
				if (fks.some((fk) => fk.table === 'loyalty_ledger')) parents.push(name)
			}
			// The ledger is rebuilt by copy in several migrations; that is safe only
			// while nothing points at it.
			expect(parents).toEqual([])
		} finally {
			client.close()
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})
})

describe('loyalty promotions (migration 0035)', () => {
	it('widens the ledger type, keeps the append-only triggers and holds the promotion checks', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-db-loyalty-35-'))
		const upgraded = createClient({ url: `file:${path.join(dir, 'up.db')}` })
		try {
			const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
			const copy = path.join(dir, 'drizzle')
			fs.cpSync(path.join(pkgRoot, 'drizzle'), copy, { recursive: true })
			const journalPath = path.join(copy, 'meta', '_journal.json')
			const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'))
			const entries = journal.entries as { tag: string }[]
			fs.writeFileSync(
				journalPath,
				JSON.stringify({
					...journal,
					entries: entries.filter((e) => e.tag < '0035_loyalty_promotions'),
				}),
			)
			const old = drizzle(upgraded)
			await migrate(old, { migrationsFolder: copy })
			await old.run(sql`PRAGMA foreign_keys = ON`)
			await old.run(
				sql`INSERT INTO customers (id, name, phone) VALUES ('c1', 'A', '+1555')`,
			)
			await old.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l1', 'c1', 'referral', 5, 5, 'k1', 'system')`,
			)
			await rejectsWith(
				old.run(
					sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l0', 'c1', 'promotion', 5, 10, 'k0', 'system')`,
				),
				/CHECK|constraint/i,
			)
			fs.writeFileSync(journalPath, JSON.stringify(journal))
			await migrate(old, { migrationsFolder: copy })
			expect(await old.all(sql`SELECT * FROM loyalty_ledger`)).toMatchObject([
				{ id: 'l1', type: 'referral', points: 5 },
			])
			await old.run(
				sql`INSERT INTO loyalty_ledger (id, customer_id, type, points, balance_after, idempotency_key, actor) VALUES ('l2', 'c1', 'promotion', 5, 10, 'k2', 'system')`,
			)
			await rejectsWith(
				old.run(sql`UPDATE loyalty_ledger SET points = 9`),
				/append-only/,
			)
			await rejectsWith(old.run(sql`DELETE FROM loyalty_ledger`), /append-only/)

			const insert = (kind: string, value: unknown, extra = '') =>
				old.run(
					sql.raw(
						`INSERT INTO loyalty_promotions (id, name, kind, value${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ('${Math.random()}', 'P', '${kind}', ${value}${extra ? ', ' + extra.split('=')[1] : ''})`,
					),
				)
			await insert('multiplier', 20000)
			await insert('bonus', 5)
			await rejectsWith(insert('multiplier', 10000), /CHECK|constraint/i)
			await rejectsWith(insert('multiplier', 100001), /CHECK|constraint/i)
			await rejectsWith(insert('bonus', 0), /CHECK|constraint/i)
			await rejectsWith(insert('bonus', 100001), /CHECK|constraint/i)
			await rejectsWith(insert('bonus', 5.5), /CHECK|constraint/i)
			await rejectsWith(insert('other', 5), /CHECK|constraint/i)
			await rejectsWith(
				old.run(
					sql`INSERT INTO loyalty_promotions (id, name, kind, value, starts_at, ends_at) VALUES ('w1', 'P', 'bonus', 5, 10, 10)`,
				),
				/CHECK|constraint/i,
			)
			await rejectsWith(
				old.run(
					sql`INSERT INTO loyalty_promotions (id, name, kind, value, max_points) VALUES ('m1', 'P', 'bonus', 5, 0)`,
				),
				/CHECK|constraint/i,
			)
		} finally {
			upgraded.close()
			fs.rmSync(dir, { recursive: true, force: true })
		}
	})
})
