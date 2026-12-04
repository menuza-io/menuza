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
	loyaltyLedger,
	loyaltyProgram,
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
			'loyalty_ledger',
			'loyalty_program',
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
})
