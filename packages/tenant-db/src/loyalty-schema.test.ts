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
})
