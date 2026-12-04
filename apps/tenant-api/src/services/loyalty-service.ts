import {
	LOYALTY_HISTORY_LIMIT,
	LOYALTY_MAX_BALANCE,
	type LoyaltyAdjustmentReason,
	type LoyaltyErrorCode,
	type LoyaltyLedgerRow,
	type LoyaltyMemberRow,
	type LoyaltyProgramStatus,
	type LoyaltyProgramView,
	type LoyaltyUnitLabel,
} from '@repo/common/loyalty'
import {
	customers,
	loyaltyAccounts,
	loyaltyLedger,
	loyaltyProgram,
	runTenantTransaction,
	type TenantDatabase,
} from '@repo/tenant-db'
import { and, count, desc, eq, or, sql } from 'drizzle-orm'
import { retryOnSqliteBusy } from '../lib/sqlite-retry.ts'

/**
 * Loyalty points, slice 1: one program per organization and a points ledger
 * with manual adjustments. Regional data: balances belong to a customer, so
 * they live in the tenant database next to the customer and never reach the
 * control plane.
 *
 * Every balance change is one ledger row plus the running total in
 * `loyalty_accounts`, written in one transaction. A balance never goes below
 * zero (the service refuses, and the table CHECK backs it up). A repeated
 * idempotency key is the same change: it returns the first result and writes
 * nothing.
 */

type Failure = { ok: false; status: 404 | 409; code: LoyaltyErrorCode }
export type LoyaltyResult<T> = { ok: true; value: T } | Failure

const ok = <T>(value: T): LoyaltyResult<T> => ({ ok: true, value })
const fail = (status: Failure['status'], code: LoyaltyErrorCode): Failure => ({
	ok: false,
	status,
	code,
})

export async function readProgram(
	db: TenantDatabase,
): Promise<LoyaltyProgramView> {
	const [row] = await db
		.select()
		.from(loyaltyProgram)
		.where(eq(loyaltyProgram.id, 'default'))
		.limit(1)
	if (!row) return { status: 'paused', unitLabel: 'points', updatedAt: null }
	return {
		status: row.status,
		unitLabel: row.unitLabel,
		updatedAt: row.updatedAt,
	}
}

export async function saveProgram(
	db: TenantDatabase,
	input: { status: LoyaltyProgramStatus; unitLabel: LoyaltyUnitLabel },
	actor: string,
	now: number,
): Promise<LoyaltyProgramView> {
	await retryOnSqliteBusy(() =>
		db
			.insert(loyaltyProgram)
			.values({ id: 'default', ...input, updatedAt: now, updatedBy: actor })
			.onConflictDoUpdate({
				target: loyaltyProgram.id,
				set: { ...input, updatedAt: now, updatedBy: actor },
			}),
	)
	return readProgram(db)
}

/** Escapes `%`, `_` and the escape character for a LIKE pattern. */
function likePattern(search: string): string {
	return `%${search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
}

export async function listMembers(
	db: TenantDatabase,
	opts: { search: string; page: number; limit: number },
): Promise<{ members: LoyaltyMemberRow[]; total: number }> {
	const term = opts.search.trim().toLowerCase()
	const where = term
		? or(
				sql`lower(${customers.name}) LIKE ${likePattern(term)} ESCAPE '\\'`,
				sql`lower(coalesce(${customers.phone}, '')) LIKE ${likePattern(term)} ESCAPE '\\'`,
			)
		: undefined
	const balance = sql<number>`coalesce(${loyaltyAccounts.balance}, 0)`
	const [totalRow] = await db
		.select({ value: count() })
		.from(customers)
		.where(where)
	const rows = await db
		.select({
			customerId: customers.id,
			name: customers.name,
			phone: customers.phone,
			balance,
			lifetimeEarned: sql<number>`coalesce(${loyaltyAccounts.lifetimeEarned}, 0)`,
		})
		.from(customers)
		.leftJoin(loyaltyAccounts, eq(loyaltyAccounts.customerId, customers.id))
		.where(where)
		.orderBy(desc(balance), customers.name, customers.id)
		.limit(opts.limit)
		.offset((opts.page - 1) * opts.limit)
	return { members: rows, total: totalRow?.value ?? 0 }
}

export type LoyaltyMemberDetail = LoyaltyMemberRow & {
	history: LoyaltyLedgerRow[]
}

export async function readMember(
	db: TenantDatabase,
	customerId: string,
): Promise<LoyaltyResult<LoyaltyMemberDetail>> {
	const [row] = await db
		.select({
			customerId: customers.id,
			name: customers.name,
			phone: customers.phone,
			balance: sql<number>`coalesce(${loyaltyAccounts.balance}, 0)`,
			lifetimeEarned: sql<number>`coalesce(${loyaltyAccounts.lifetimeEarned}, 0)`,
		})
		.from(customers)
		.leftJoin(loyaltyAccounts, eq(loyaltyAccounts.customerId, customers.id))
		.where(eq(customers.id, customerId))
		.limit(1)
	if (!row) return fail(404, 'customer_not_found')
	const history = await db
		.select({
			id: loyaltyLedger.id,
			points: loyaltyLedger.points,
			balanceAfter: loyaltyLedger.balanceAfter,
			reason: loyaltyLedger.reason,
			createdAt: loyaltyLedger.createdAt,
		})
		.from(loyaltyLedger)
		.where(eq(loyaltyLedger.customerId, customerId))
		.orderBy(desc(loyaltyLedger.createdAt), desc(loyaltyLedger.id))
		.limit(LOYALTY_HISTORY_LIMIT)
	return ok({ ...row, history })
}

export type AdjustResult = {
	balance: number
	entry: LoyaltyLedgerRow
	replayed: boolean
}

export async function adjustPoints(
	db: TenantDatabase,
	input: {
		customerId: string
		points: number
		reason: LoyaltyAdjustmentReason
		idempotencyKey: string
		actor: string
		now: number
	},
): Promise<LoyaltyResult<AdjustResult>> {
	// Two requests with the same key can both miss the lookup; the loser's
	// ledger insert then hits the unique index and its transaction rolls back
	// (account change included). Run it once more: it now finds the first row.
	for (let attempt = 0; ; attempt++) {
		try {
			return await adjustOnce(db, input)
		} catch (error) {
			if (attempt >= 1 || !isIdempotencyRace(error)) throw error
		}
	}
}

function isIdempotencyRace(error: unknown): boolean {
	for (
		let e = error;
		e instanceof Error;
		e = (e as { cause?: unknown }).cause
	) {
		if (
			/UNIQUE constraint failed: loyalty_ledger\.idempotency_key/i.test(
				e.message,
			)
		) {
			return true
		}
	}
	return false
}

type AdjustInput = Parameters<typeof adjustPoints>[1]

class Refusal extends Error {
	constructor(readonly failure: Failure) {
		super(failure.code)
	}
}

async function adjustOnce(
	db: TenantDatabase,
	input: AdjustInput,
): Promise<LoyaltyResult<AdjustResult>> {
	try {
		return await adjustInTransaction(db, input)
	} catch (error) {
		if (error instanceof Refusal) return error.failure
		throw error
	}
}

async function adjustInTransaction(
	db: TenantDatabase,
	input: AdjustInput,
): Promise<LoyaltyResult<AdjustResult>> {
	return retryOnSqliteBusy(() =>
		runTenantTransaction(
			db,
			async (tx): Promise<LoyaltyResult<AdjustResult>> => {
				const [previous] = await tx
					.select()
					.from(loyaltyLedger)
					.where(eq(loyaltyLedger.idempotencyKey, input.idempotencyKey))
					.limit(1)
				if (previous) {
					const same =
						previous.customerId === input.customerId &&
						previous.points === input.points &&
						previous.reason === input.reason
					if (!same) return fail(409, 'idempotency_conflict')
					const [account] = await tx
						.select({ balance: loyaltyAccounts.balance })
						.from(loyaltyAccounts)
						.where(eq(loyaltyAccounts.customerId, input.customerId))
					return ok({
						balance: account?.balance ?? previous.balanceAfter,
						entry: toRow(previous),
						replayed: true,
					})
				}

				const [program] = await tx
					.select({ status: loyaltyProgram.status })
					.from(loyaltyProgram)
					.where(eq(loyaltyProgram.id, 'default'))
				if (program?.status !== 'active') return fail(409, 'program_inactive')

				const [customer] = await tx
					.select({ id: customers.id })
					.from(customers)
					.where(eq(customers.id, input.customerId))
				if (!customer) return fail(404, 'customer_not_found')

				// One atomic statement computes the new balance from the stored one,
				// so overlapping adjustments add up instead of overwriting each
				// other. The WHERE keeps it within zero and the limit; no row back
				// means it was refused.
				await tx
					.insert(loyaltyAccounts)
					.values({ customerId: input.customerId, updatedAt: input.now })
					.onConflictDoNothing()
				const added = input.points > 0 ? input.points : 0
				const [updated] = await tx
					.update(loyaltyAccounts)
					.set({
						balance: sql`${loyaltyAccounts.balance} + ${input.points}`,
						lifetimeEarned: sql`${loyaltyAccounts.lifetimeEarned} + ${added}`,
						updatedAt: input.now,
					})
					.where(
						and(
							eq(loyaltyAccounts.customerId, input.customerId),
							sql`${loyaltyAccounts.balance} + ${input.points} >= 0`,
							sql`${loyaltyAccounts.balance} + ${input.points} <= ${LOYALTY_MAX_BALANCE}`,
						),
					)
					.returning({ balance: loyaltyAccounts.balance })
				if (!updated) {
					// Thrown, not returned, so the transaction rolls back and a refused
					// change leaves no empty account row behind.
					throw new Refusal(
						fail(
							409,
							input.points < 0 ? 'insufficient_balance' : 'balance_limit',
						),
					)
				}
				const next = updated.balance
				const [entry] = await tx
					.insert(loyaltyLedger)
					.values({
						customerId: input.customerId,
						type: 'adjustment',
						points: input.points,
						balanceAfter: next,
						reason: input.reason,
						idempotencyKey: input.idempotencyKey,
						actor: input.actor,
						createdAt: input.now,
					})
					.returning()
				return ok({ balance: next, entry: toRow(entry!), replayed: false })
			},
		),
	)
}

function toRow(row: {
	id: string
	points: number
	balanceAfter: number
	reason: LoyaltyAdjustmentReason | null
	createdAt: number
}): LoyaltyLedgerRow {
	return {
		id: row.id,
		points: row.points,
		balanceAfter: row.balanceAfter,
		reason: row.reason,
		createdAt: row.createdAt,
	}
}
