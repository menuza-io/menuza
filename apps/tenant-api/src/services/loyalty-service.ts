import {
	applyTierMultiplier,
	earnedPoints,
	localDay,
	LOYALTY_HISTORY_LIMIT,
	LOYALTY_MAX_BALANCE,
	LOYALTY_MAX_EVENT_MINOR,
	type LoyaltyLedgerType,
	type LoyaltySkipReason,
	type LoyaltyAdjustmentReason,
	type LoyaltyAppliedPromotion,
	type LoyaltyErrorCode,
	type LoyaltyLedgerRow,
	type LoyaltyMemberRow,
	type LoyaltyProgramView,
	type LoyaltyRedemptionView,
	type LoyaltyTierStanding,
	tierStanding,
} from '@repo/common/loyalty'
import {
	customers,
	loyaltyAccounts,
	loyaltyLedger,
	loyaltyProgram,
	loyaltyPromotions,
	runTenantTransaction,
	type TenantDatabase,
} from '@repo/tenant-db'
import { and, count, desc, eq, or, sql } from 'drizzle-orm'
import { retryOnSqliteBusy } from '../lib/sqlite-retry.ts'
import { getLoyaltyEarnSource } from './loyalty-earn-sources.ts'
import { readMemberRedemptionViews } from './loyalty-redemption-views.ts'
import {
	promotionBonusInTx,
	promotionKeyFor,
} from './loyalty-promotions-service.ts'
import { creditReferralInTx } from './loyalty-referral-service.ts'
import { listTiers, readStandingInTx } from './loyalty-tiers-service.ts'

/**
 * Loyalty points, slices 1 and 2: one program per organization, a points
 * ledger with manual adjustments, earning from events a registered source
 * reports, and a one-time welcome bonus. Regional data: balances belong to a customer, so
 * they live in the tenant database next to the customer and never reach the
 * control plane.
 *
 * Every balance change is one ledger row plus the running total in
 * `loyalty_accounts`, written in one transaction. A balance never goes below
 * zero (the service refuses, and the table CHECK backs it up). A repeated
 * idempotency key is the same change: it returns the first result and writes
 * nothing.
 */

export type Failure = { ok: false; status: 404 | 409; code: LoyaltyErrorCode }
export type LoyaltyResult<T> = { ok: true; value: T } | Failure

export const ok = <T>(value: T): LoyaltyResult<T> => ({ ok: true, value })
export const fail = (
	status: Failure['status'],
	code: LoyaltyErrorCode,
): Failure => ({
	ok: false,
	status,
	code,
})

const DEFAULT_PROGRAM: LoyaltyProgramView = {
	status: 'paused',
	unitLabel: 'points',
	earnMethod: 'spend',
	earnPoints: 1,
	earnPerMinor: 100,
	currency: null,
	minimumSpendMinor: 0,
	timeZone: 'UTC',
	welcomePoints: 0,
	expiryMonths: null,
	updatedAt: null,
}

export async function readProgram(
	db: Pick<TenantDatabase, 'select'>,
): Promise<LoyaltyProgramView> {
	const [row] = await db
		.select()
		.from(loyaltyProgram)
		.where(eq(loyaltyProgram.id, 'default'))
		.limit(1)
	if (!row) return DEFAULT_PROGRAM
	return {
		status: row.status,
		unitLabel: row.unitLabel,
		earnMethod: row.earnMethod,
		earnPoints: row.earnPoints,
		earnPerMinor: row.earnPerMinor,
		currency: row.currency,
		minimumSpendMinor: row.minimumSpendMinor,
		timeZone: row.timeZone,
		welcomePoints: row.welcomePoints,
		expiryMonths: row.expiryMonths,
		updatedAt: row.updatedAt,
	}
}

/** What the program form saves. Expiry has its own route and is never touched here. */
export type LoyaltyProgramInput = Omit<
	LoyaltyProgramView,
	'updatedAt' | 'expiryMonths'
>

export async function saveProgram(
	db: TenantDatabase,
	input: LoyaltyProgramInput,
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
	const tiers = await listTiers(db)
	return {
		members: rows.map((row) => ({
			...row,
			tier: tierStanding(tiers, row.lifetimeEarned).current?.name ?? null,
		})),
		total: totalRow?.value ?? 0,
	}
}

export type LoyaltyMemberDetail = LoyaltyMemberRow & {
	history: LoyaltyLedgerRow[]
	redemptions: LoyaltyRedemptionView[]
	tierStanding: LoyaltyTierStanding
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
			type: loyaltyLedger.type,
			reason: loyaltyLedger.reason,
			source: loyaltyLedger.source,
			createdAt: loyaltyLedger.createdAt,
		})
		.from(loyaltyLedger)
		.where(eq(loyaltyLedger.customerId, customerId))
		.orderBy(desc(loyaltyLedger.createdAt), desc(loyaltyLedger.id))
		.limit(LOYALTY_HISTORY_LIMIT)
	const redemptions = await readMemberRedemptionViews(
		db,
		customerId,
		LOYALTY_HISTORY_LIMIT,
	)
	const standing = tierStanding(await listTiers(db), row.lifetimeEarned)
	return ok({
		...row,
		tier: standing.current?.name ?? null,
		history,
		redemptions,
		tierStanding: standing,
	})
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

/**
 * The `referrals.referee_customer_id` branch is for `claimReferral` (a lost race
 * on a friend's single referral row is retried and then replays); earns never
 * insert referral rows.
 */
export function isIdempotencyRace(error: unknown): boolean {
	for (
		let e = error;
		e instanceof Error;
		e = (e as { cause?: unknown }).cause
	) {
		if (
			/UNIQUE constraint failed: loyalty_(ledger\.(idempotency_key|customer_id, loyalty_ledger\.earn_day)|redemptions\.idempotency_key|rewards\.id|referrals\.referee_customer_id)/i.test(
				e.message,
			)
		) {
			return true
		}
	}
	return false
}

type AdjustInput = Parameters<typeof adjustPoints>[1]

export class Refusal extends Error {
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

				const posted = await postToLedger(tx, {
					customerId: input.customerId,
					type: 'adjustment',
					points: input.points,
					reason: input.reason,
					idempotencyKey: input.idempotencyKey,
					actor: input.actor,
					now: input.now,
				})
				return ok({
					balance: posted.balance,
					entry: posted.entry,
					replayed: false,
				})
			},
		),
	)
}

export type Tx = Parameters<Parameters<typeof runTenantTransaction>[1]>[0]

type Posting = {
	customerId: string
	type: LoyaltyLedgerType
	points: number
	reason?: LoyaltyAdjustmentReason
	source?: string
	sourceRef?: string
	earnDay?: string
	idempotencyKey: string
	actor: string
	now: number
}

/** Returning held points is not new earning and must always be possible. */
const RETURNS_POINTS: readonly LoyaltyLedgerType[] = ['redeem_release']

/**
 * The one place a balance changes: one atomic statement computes the new
 * balance from the stored one (so overlapping changes add up instead of
 * overwriting each other), and one ledger row records it. The WHERE keeps the
 * balance within zero and the limit; no row back means it was refused. A
 * refusal is thrown, not returned, so the transaction rolls back and a refused
 * change leaves no empty account row behind.
 */
export async function postToLedger(
	tx: Tx,
	posting: Posting,
): Promise<{ balance: number; entry: LoyaltyLedgerRow }> {
	await tx
		.insert(loyaltyAccounts)
		.values({ customerId: posting.customerId, updatedAt: posting.now })
		.onConflictDoNothing()
	const returned = RETURNS_POINTS.includes(posting.type)
	// A return neither counts as earned nor is held back by the balance limit
	// (the balance may have grown while the points were on hold).
	const added = posting.points > 0 && !returned ? posting.points : 0
	const [updated] = await tx
		.update(loyaltyAccounts)
		.set({
			balance: sql`${loyaltyAccounts.balance} + ${posting.points}`,
			lifetimeEarned: sql`${loyaltyAccounts.lifetimeEarned} + ${added}`,
			updatedAt: posting.now,
		})
		.where(
			and(
				eq(loyaltyAccounts.customerId, posting.customerId),
				sql`${loyaltyAccounts.balance} + ${posting.points} >= 0`,
				// Only a credit is held to the limit. A debit always lowers the
				// balance, so it must pass even from a balance above the cap.
				returned || posting.points < 0
					? undefined
					: sql`${loyaltyAccounts.balance} + ${posting.points} <= ${LOYALTY_MAX_BALANCE}`,
			),
		)
		.returning({ balance: loyaltyAccounts.balance })
	if (!updated) {
		throw new Refusal(
			fail(409, posting.points < 0 ? 'insufficient_balance' : 'balance_limit'),
		)
	}
	const [entry] = await tx
		.insert(loyaltyLedger)
		.values({
			customerId: posting.customerId,
			type: posting.type,
			points: posting.points,
			balanceAfter: updated.balance,
			reason: posting.reason ?? null,
			source: posting.source ?? null,
			sourceRef: posting.sourceRef ?? null,
			earnDay: posting.earnDay ?? null,
			idempotencyKey: posting.idempotencyKey,
			actor: posting.actor,
			createdAt: posting.now,
		})
		.returning()
	return { balance: updated.balance, entry: toRow(entry!) }
}

/** Runs `attempt`, once more if it lost a race on a unique ledger key. */
export async function withRaceRetry<T>(attempt: () => Promise<T>): Promise<T> {
	for (let tries = 0; ; tries++) {
		try {
			return await attempt()
		} catch (error) {
			if (error instanceof Refusal) throw error
			if (tries >= 1 || !isIdempotencyRace(error)) throw error
		}
	}
}

export type EarnOutcome =
	| {
			outcome: 'earned'
			points: number
			welcomePoints: number
			/** The promotion bonus paid as its own ledger row, or null. */
			promotion: LoyaltyAppliedPromotion | null
			balance: number
			entry: LoyaltyLedgerRow
			replayed: boolean
	  }
	| { outcome: 'skipped'; reason: LoyaltySkipReason }

const SYSTEM_ACTOR = 'system'

const skipped = (reason: LoyaltySkipReason) =>
	ok<EarnOutcome>({ outcome: 'skipped', reason })

/**
 * Earns points from one finished event a registered source reports. The
 * source is re-read here, never a client's numbers. `earn:<source>:<ref>` is
 * the idempotency key, so one event earns at most once however often it is
 * reported; a repeat returns the first result. The first qualifying event of a
 * customer also grants the welcome bonus (if it is on), in the same
 * transaction.
 */
export async function earnFromSource(
	db: TenantDatabase,
	input: { source: string; sourceRef: string; now: number },
): Promise<LoyaltyResult<EarnOutcome>> {
	const source = getLoyaltyEarnSource(input.source)
	if (!source) return fail(404, 'unknown_source')
	const key = `earn:${input.source}:${input.sourceRef}`

	try {
		return await withRaceRetry(async () => {
			// A repeat answers from the ledger first, so a source that has changed
			// since (a later refund, a cancelled event) cannot rewrite the answer.
			const [previous] = await db
				.select()
				.from(loyaltyLedger)
				.where(eq(loyaltyLedger.idempotencyKey, key))
				.limit(1)
			if (previous) return ok(await replayedEarn(db, previous))

			const facts = await source.read(db, input.sourceRef)
			if (!facts) return fail(404, 'source_event_not_found')
			if (facts.state === 'open') return fail(409, 'source_event_open')
			if (facts.state === 'cancelled') return skipped('cancelled')
			if (!facts.customerId) return skipped('no_customer')
			const customerId = facts.customerId
			if (
				!Number.isFinite(facts.occurredAt) ||
				!Number.isSafeInteger(facts.amountMinor) ||
				facts.amountMinor < 0 ||
				facts.amountMinor > LOYALTY_MAX_EVENT_MINOR
			) {
				return skipped('invalid_event')
			}
			// The rule is read again inside every transaction attempt, so a busy
			// retry never works from a program that was saved in the meantime.
			const evaluate = (program: LoyaltyProgramView) => {
				if (program.status !== 'active') return skipped('program_inactive')
				if (
					program.earnMethod === 'spend' &&
					(program.currency === null || program.currency !== facts.currency)
				) {
					return skipped('currency_mismatch')
				}
				const points = earnedPoints(program, facts.amountMinor)
				if (points <= 0) return skipped('below_minimum')
				const earnDay =
					program.earnMethod === 'visit'
						? safeLocalDay(facts.occurredAt, program.timeZone)
						: undefined
				return { points, earnDay }
			}
			const early = evaluate(await readProgram(db))
			if ('ok' in early) return early as LoyaltyResult<EarnOutcome>

			return await retryOnSqliteBusy(() =>
				runTenantTransaction(
					db,
					async (tx): Promise<LoyaltyResult<EarnOutcome>> => {
						// Checked again inside the transaction: another writer may have
						// won while the source was being read.
						const [again] = await tx
							.select()
							.from(loyaltyLedger)
							.where(eq(loyaltyLedger.idempotencyKey, key))
							.limit(1)
						if (again) return ok(await replayedEarn(tx, again))
						const program = await readProgram(tx)
						const verdict = evaluate(program)
						if ('ok' in verdict) return verdict as LoyaltyResult<EarnOutcome>
						const { points: basePoints, earnDay } = verdict
						// The tier is read here, inside the attempt: a tier list saved or
						// lifetime points earned meanwhile are seen, never a stale copy.
						const standing = await readStandingInTx(tx, customerId)
						const points = applyTierMultiplier(
							basePoints,
							standing.current?.multiplierBp ?? 0,
						)
						const [customer] = await tx
							.select({ id: customers.id })
							.from(customers)
							.where(eq(customers.id, customerId))
						if (!customer) return skipped('no_customer')
						if (earnDay) {
							const [visited] = await tx
								.select({ id: loyaltyLedger.id })
								.from(loyaltyLedger)
								.where(
									and(
										eq(loyaltyLedger.customerId, customerId),
										eq(loyaltyLedger.earnDay, earnDay),
									),
								)
								.limit(1)
							if (visited) return skipped('already_visited_today')
						}
						const welcome = await welcomeInTransaction(tx, program, {
							customerId,
							earnKey: key,
							now: input.now,
						})
						const posted = await postToLedger(tx, {
							customerId,
							type: 'earn',
							points,
							source: input.source,
							sourceRef: input.sourceRef,
							earnDay,
							idempotencyKey: key,
							actor: SYSTEM_ACTOR,
							now: input.now,
						})
						// A live promotion pays its bonus as its own ledger row, from the
						// points this event earned (promotions are read here, again).
						const promotion = await promotionBonusInTx(tx, postToLedger, {
							customerId,
							earnKey: key,
							earned: points,
							balance: posted.balance,
							occurredAt: facts.occurredAt,
							now: input.now,
						})
						// A friend's first earn pays the referral bonus to both sides, in
						// this same transaction (settings and balances read here again).
						const referralBonus = await creditReferralInTx(tx, postToLedger, {
							refereeCustomerId: customerId,
							now: input.now,
						})
						return ok<EarnOutcome>({
							outcome: 'earned',
							points,
							welcomePoints: welcome,
							promotion,
							// The promotion and the friend's referral bonus are already in
							// the account, so the balance reported is the one a replay reads.
							balance:
								posted.balance + (promotion?.points ?? 0) + referralBonus,
							entry: posted.entry,
							replayed: false,
						})
					},
				),
			)
		})
	} catch (error) {
		if (error instanceof Refusal) return error.failure
		throw error
	}
}

/**
 * The stored zone was valid when saved, but a runtime with another ICU build
 * may not know it: fall back to UTC instead of failing the earn.
 */
function safeLocalDay(atMs: number, timeZone: string): string {
	try {
		return localDay(atMs, timeZone)
	} catch {
		return localDay(atMs, 'UTC')
	}
}

async function replayedEarn(
	db: Pick<TenantDatabase, 'select'>,
	previous: Parameters<typeof toRow>[0] & {
		customerId: string
		idempotencyKey: string
	},
): Promise<EarnOutcome> {
	const [account] = await db
		.select({ balance: loyaltyAccounts.balance })
		.from(loyaltyAccounts)
		.where(eq(loyaltyAccounts.customerId, previous.customerId))
	// The welcome bonus paid with this earn was written in its transaction.
	const [welcome] = await db
		.select({ points: loyaltyLedger.points })
		.from(loyaltyLedger)
		.where(
			and(
				eq(loyaltyLedger.idempotencyKey, `welcome:${previous.customerId}`),
				// The welcome row names the earn it was paid with.
				eq(loyaltyLedger.sourceRef, previous.idempotencyKey),
			),
		)
		.limit(1)
	// The promotion bonus is its own row with a key derived from the earn's.
	const [bonus] = await db
		.select({
			points: loyaltyLedger.points,
			promotionId: loyaltyLedger.sourceRef,
		})
		.from(loyaltyLedger)
		.where(
			eq(
				loyaltyLedger.idempotencyKey,
				promotionKeyFor(previous.idempotencyKey),
			),
		)
		.limit(1)
	let promotion: LoyaltyAppliedPromotion | null = null
	if (bonus?.promotionId) {
		// The name is today's; null when the promotion was deleted since.
		const [named] = await db
			.select({ name: loyaltyPromotions.name })
			.from(loyaltyPromotions)
			.where(eq(loyaltyPromotions.id, bonus.promotionId))
		promotion = {
			id: bonus.promotionId,
			name: named?.name ?? null,
			points: bonus.points,
		}
	}
	return {
		outcome: 'earned',
		points: previous.points,
		welcomePoints: welcome?.points ?? 0,
		promotion,
		balance: account?.balance ?? previous.balanceAfter,
		entry: toRow(previous),
		replayed: true,
	}
}

/**
 * Grants the welcome bonus once per customer, inside the caller's
 * transaction. Returns the points granted, or 0 when it is off or already
 * given. `welcome:<customer>` is the idempotency key.
 */
async function welcomeInTransaction(
	tx: Tx,
	program: LoyaltyProgramView,
	input: { customerId: string; earnKey: string; now: number },
): Promise<number> {
	if (program.welcomePoints <= 0) return 0
	const key = `welcome:${input.customerId}`
	const [given] = await tx
		.select({ id: loyaltyLedger.id })
		.from(loyaltyLedger)
		.where(eq(loyaltyLedger.idempotencyKey, key))
		.limit(1)
	if (given) return 0
	await postToLedger(tx, {
		customerId: input.customerId,
		type: 'welcome',
		points: program.welcomePoints,
		// Links the bonus to the earn it was paid with (ids only).
		sourceRef: input.earnKey,
		idempotencyKey: key,
		actor: SYSTEM_ACTOR,
		now: input.now,
	})
	return program.welcomePoints
}

export type WelcomeResult = {
	balance: number
	entry: LoyaltyLedgerRow
	replayed: boolean
}

/** An operator enrolls a customer: grants the welcome bonus, once. */
export async function grantWelcomeBonus(
	db: TenantDatabase,
	input: { customerId: string; now: number },
): Promise<LoyaltyResult<WelcomeResult>> {
	try {
		return await withRaceRetry(() =>
			retryOnSqliteBusy(() =>
				runTenantTransaction(
					db,
					async (tx): Promise<LoyaltyResult<WelcomeResult>> => {
						const key = `welcome:${input.customerId}`
						const [previous] = await tx
							.select()
							.from(loyaltyLedger)
							.where(eq(loyaltyLedger.idempotencyKey, key))
							.limit(1)
						if (previous) {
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
						const program = await readProgram(tx)
						if (program.status !== 'active')
							return fail(409, 'program_inactive')
						if (program.welcomePoints <= 0) return fail(409, 'welcome_off')
						const [customer] = await tx
							.select({ id: customers.id })
							.from(customers)
							.where(eq(customers.id, input.customerId))
						if (!customer) return fail(404, 'customer_not_found')
						const posted = await postToLedger(tx, {
							customerId: input.customerId,
							type: 'welcome',
							points: program.welcomePoints,
							idempotencyKey: key,
							actor: SYSTEM_ACTOR,
							now: input.now,
						})
						return ok({ ...posted, replayed: false })
					},
				),
			),
		)
	} catch (error) {
		if (error instanceof Refusal) return error.failure
		throw error
	}
}

export function toRow(row: {
	id: string
	points: number
	balanceAfter: number
	type: LoyaltyLedgerType
	reason: LoyaltyAdjustmentReason | null
	source: string | null
	createdAt: number
}): LoyaltyLedgerRow {
	return {
		id: row.id,
		points: row.points,
		balanceAfter: row.balanceAfter,
		type: row.type,
		reason: row.reason,
		source: row.source,
		createdAt: row.createdAt,
	}
}
