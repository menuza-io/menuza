import {
	LOYALTY_MAX_BALANCE,
	LOYALTY_REFERRAL_CODE_ALPHABET,
	LOYALTY_REFERRAL_CODE_LENGTH,
	LOYALTY_REFERRAL_MAX_PER_REFERRER,
	normalizeReferralCode,
	referralsOn,
	type LoyaltyReferralSettings,
	type LoyaltyReferralSummary,
	type LoyaltyWalletReferral,
} from '@repo/common/loyalty'
import {
	customers,
	loyaltyAccounts,
	loyaltyLedger,
	loyaltyReferralCodes,
	loyaltyReferralSettings,
	loyaltyReferrals,
	runTenantTransaction,
	type TenantDatabase,
} from '@repo/tenant-db'
import { and, count, eq, sql } from 'drizzle-orm'
import { retryOnSqliteBusy } from '../lib/sqlite-retry.ts'
import {
	fail,
	ok,
	readProgram,
	Refusal,
	withRaceRetry,
	type LoyaltyResult,
	type postToLedger,
	type Tx,
} from './loyalty-service.ts'

/**
 * Referrals (slice 6). Regional data: who referred whom is a link between two
 * customers, so it lives in the tenant database and no answer here ever names
 * the other person.
 *
 * - A customer has one share code, made on first use.
 * - A friend enters a code once (`uq_loyalty_referrals_referee`: one referrer
 *   per customer), only while they have no earned points yet, never their own
 *   code, and never past the referrer's limit. A code that does not exist and
 *   a referrer at the limit answer the same, so a code cannot be probed.
 * - The bonus is paid when the friend first earns, inside the earn's own
 *   transaction (`creditReferralInTx`): the row moves `pending` to `credited`
 *   with one conditional UPDATE, and the ledger keys
 *   `referral:<id>:referrer|referee` make a second payment impossible. The
 *   settings and balances are read again inside that transaction.
 */

const SYSTEM_ACTOR = 'system'
const CODE_ATTEMPTS = 6

type Reader = Pick<TenantDatabase, 'select'>

function randomCode(): string {
	const alphabet = LOYALTY_REFERRAL_CODE_ALPHABET
	// Rejection sampling keeps every symbol equally likely.
	const limit = 256 - (256 % alphabet.length)
	let out = ''
	while (out.length < LOYALTY_REFERRAL_CODE_LENGTH) {
		const bytes = crypto.getRandomValues(new Uint8Array(16))
		for (const byte of bytes) {
			if (byte < limit && out.length < LOYALTY_REFERRAL_CODE_LENGTH) {
				out += alphabet[byte % alphabet.length]
			}
		}
	}
	return out
}

function safePoints(value: unknown): number {
	return typeof value === 'number' &&
		Number.isSafeInteger(value) &&
		value > 0 &&
		value <= LOYALTY_MAX_BALANCE
		? value
		: 0
}

export async function readReferralSettings(
	db: Reader,
): Promise<LoyaltyReferralSettings> {
	const [row] = await db
		.select({
			referrerPoints: loyaltyReferralSettings.referrerPoints,
			refereePoints: loyaltyReferralSettings.refereePoints,
		})
		.from(loyaltyReferralSettings)
		.where(eq(loyaltyReferralSettings.id, 'default'))
		.limit(1)
	return {
		referrerPoints: safePoints(row?.referrerPoints),
		refereePoints: safePoints(row?.refereePoints),
	}
}

export async function saveReferralSettings(
	db: TenantDatabase,
	input: LoyaltyReferralSettings,
	actor: string,
	now: number,
): Promise<LoyaltyReferralSettings> {
	const values = {
		referrerPoints: input.referrerPoints,
		refereePoints: input.refereePoints,
		updatedAt: now,
		updatedBy: actor,
	}
	await retryOnSqliteBusy(() =>
		db
			.insert(loyaltyReferralSettings)
			.values({ id: 'default', ...values })
			.onConflictDoUpdate({
				target: loyaltyReferralSettings.id,
				set: values,
			}),
	)
	return readReferralSettings(db)
}

/** Totals for the operator page: counts and points, never a person. */
export async function readReferralSummary(
	db: Reader,
): Promise<LoyaltyReferralSummary> {
	const rows = await db
		.select({
			status: loyaltyReferrals.status,
			total: count(),
			referrerPoints: sql<number>`coalesce(sum(${loyaltyReferrals.referrerPoints}), 0)`,
			refereePoints: sql<number>`coalesce(sum(${loyaltyReferrals.refereePoints}), 0)`,
		})
		.from(loyaltyReferrals)
		.groupBy(loyaltyReferrals.status)
	const credited = rows.find((row) => row.status === 'credited')
	return {
		settings: await readReferralSettings(db),
		pending: rows.find((row) => row.status === 'pending')?.total ?? 0,
		credited: credited?.total ?? 0,
		referrerPointsGranted: Number(credited?.referrerPoints ?? 0),
		refereePointsGranted: Number(credited?.refereePoints ?? 0),
	}
}

/** The customer's share code, made on first use. Safe to call repeatedly. */
async function ensureCode(
	db: TenantDatabase,
	customerId: string,
	now: number,
): Promise<string | null> {
	const find = async () => {
		const [row] = await db
			.select({ code: loyaltyReferralCodes.code })
			.from(loyaltyReferralCodes)
			.where(eq(loyaltyReferralCodes.customerId, customerId))
			.limit(1)
		return row?.code ?? null
	}
	const existing = await find()
	if (existing) return existing
	for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
		// A clash on the customer or on the code is ignored; the read below says
		// which one happened, and a clash on the code simply tries a new one.
		await retryOnSqliteBusy(() =>
			db
				.insert(loyaltyReferralCodes)
				.values({ customerId, code: randomCode(), createdAt: now })
				.onConflictDoNothing(),
		)
		const made = await find()
		if (made) return made
	}
	return null
}

export async function readReferralCard(
	db: TenantDatabase,
	customerId: string,
	now: number,
): Promise<LoyaltyResult<LoyaltyWalletReferral>> {
	const [customer] = await db
		.select({ id: customers.id })
		.from(customers)
		.where(eq(customers.id, customerId))
		.limit(1)
	if (!customer) return fail(404, 'customer_not_found')
	const [program, settings] = await Promise.all([
		readProgram(db),
		readReferralSettings(db),
	])
	const enabled = program.status === 'active' && referralsOn(settings)
	const [mine] = await db
		.select({ id: loyaltyReferrals.id })
		.from(loyaltyReferrals)
		.where(eq(loyaltyReferrals.refereeCustomerId, customerId))
		.limit(1)
	const hasReferrer = Boolean(mine)
	if (!enabled) {
		return ok({
			enabled: false,
			code: null,
			referrerPoints: settings.referrerPoints,
			refereePoints: settings.refereePoints,
			pending: 0,
			credited: 0,
			hasReferrer,
			canClaim: false,
		})
	}
	const [code, counts, earned] = await Promise.all([
		ensureCode(db, customerId, now),
		db
			.select({ status: loyaltyReferrals.status, total: count() })
			.from(loyaltyReferrals)
			.where(eq(loyaltyReferrals.referrerCustomerId, customerId))
			.groupBy(loyaltyReferrals.status),
		hasEarned(db, customerId),
	])
	return ok({
		enabled: true,
		code,
		referrerPoints: settings.referrerPoints,
		refereePoints: settings.refereePoints,
		pending: counts.find((row) => row.status === 'pending')?.total ?? 0,
		credited: counts.find((row) => row.status === 'credited')?.total ?? 0,
		hasReferrer,
		canClaim: !hasReferrer && !earned,
	})
}

async function hasEarned(db: Reader, customerId: string): Promise<boolean> {
	const [row] = await db
		.select({ id: loyaltyLedger.id })
		.from(loyaltyLedger)
		.where(
			and(
				eq(loyaltyLedger.customerId, customerId),
				eq(loyaltyLedger.type, 'earn'),
			),
		)
		.limit(1)
	return Boolean(row)
}

export type ClaimResult = { replayed: boolean; refereePoints: number }

/**
 * A friend enters a share code. Every rule is checked inside the transaction
 * attempt, from rows read there; the customer id is the signed-in customer's,
 * never the request's.
 */
export async function claimReferral(
	db: TenantDatabase,
	input: { customerId: string; code: unknown; now: number },
): Promise<LoyaltyResult<ClaimResult>> {
	const code = normalizeReferralCode(input.code)
	if (!code) return fail(404, 'referral_code_invalid')
	try {
		return await withRaceRetry(() =>
			retryOnSqliteBusy(() =>
				runTenantTransaction(
					db,
					async (tx): Promise<LoyaltyResult<ClaimResult>> => {
						const program = await readProgram(tx)
						const settings = await readReferralSettings(tx)
						if (program.status !== 'active' || !referralsOn(settings)) {
							return fail(409, 'referral_off')
						}
						const [customer] = await tx
							.select({ id: customers.id })
							.from(customers)
							.where(eq(customers.id, input.customerId))
							.limit(1)
						if (!customer) return fail(404, 'customer_not_found')

						const [referrerRow] = await tx
							.select({ customerId: loyaltyReferralCodes.customerId })
							.from(loyaltyReferralCodes)
							.where(eq(loyaltyReferralCodes.code, code))
							.limit(1)

						const [existing] = await tx
							.select({
								referrerCustomerId: loyaltyReferrals.referrerCustomerId,
							})
							.from(loyaltyReferrals)
							.where(eq(loyaltyReferrals.refereeCustomerId, input.customerId))
							.limit(1)
						if (existing) {
							// The same code again is the same claim; any other is refused.
							return referrerRow?.customerId === existing.referrerCustomerId
								? ok({ replayed: true, refereePoints: settings.refereePoints })
								: fail(409, 'referral_already_claimed')
						}
						if (await hasEarned(tx, input.customerId)) {
							return fail(409, 'referral_not_new')
						}
						if (!referrerRow) return fail(404, 'referral_code_invalid')
						if (referrerRow.customerId === input.customerId) {
							return fail(409, 'referral_self')
						}
						// At the limit answers like an unknown code: a probe learns nothing.
						const [brought] = await tx
							.select({ value: count() })
							.from(loyaltyReferrals)
							.where(
								eq(loyaltyReferrals.referrerCustomerId, referrerRow.customerId),
							)
						if ((brought?.value ?? 0) >= LOYALTY_REFERRAL_MAX_PER_REFERRER) {
							return fail(404, 'referral_code_invalid')
						}
						await tx.insert(loyaltyReferrals).values({
							referrerCustomerId: referrerRow.customerId,
							refereeCustomerId: input.customerId,
							createdAt: input.now,
						})
						return ok({
							replayed: false,
							refereePoints: settings.refereePoints,
						})
					},
				),
			),
		)
	} catch (error) {
		if (error instanceof Refusal) return error.failure
		// The table's own limit (a trigger) closes the window between the count
		// above and the insert; it answers like the count does.
		if (isReferrerCapError(error)) return fail(404, 'referral_code_invalid')
		throw error
	}
}

function isReferrerCapError(error: unknown): boolean {
	for (
		let e = error;
		e instanceof Error;
		e = (e as { cause?: unknown }).cause
	) {
		if (/loyalty_referrals: referrer at limit/i.test(e.message)) return true
	}
	return false
}

/**
 * Pays the referral bonus for a friend who has just earned, inside the earn's
 * transaction (so it commits or rolls back with the earn). Returns the points
 * paid to the friend. Does nothing when the friend has no pending referral,
 * referrals have been switched off, or another writer already paid it.
 * A side whose balance would pass the account limit is skipped (paid 0), so a
 * full account never blocks the earn or the other side.
 */
export async function creditReferralInTx(
	tx: Tx,
	post: typeof postToLedger,
	input: { refereeCustomerId: string; now: number },
): Promise<number> {
	const [referral] = await tx
		.select()
		.from(loyaltyReferrals)
		.where(
			and(
				eq(loyaltyReferrals.refereeCustomerId, input.refereeCustomerId),
				eq(loyaltyReferrals.status, 'pending'),
			),
		)
		.limit(1)
	if (!referral) return 0
	const program = await readProgram(tx)
	const settings = await readReferralSettings(tx)
	if (program.status !== 'active' || !referralsOn(settings)) return 0

	// Claim the row first (one conditional UPDATE: only one writer can win), then
	// post each side. A side that would pass the account limit is refused by
	// `postToLedger` before anything is written for it, so that refusal is caught
	// and paid as 0; it never fails the earn or the other side. The limit is
	// therefore enforced by the same atomic statement that posts, not by an
	// earlier read that a second earn could outrun.
	const [claimed] = await tx
		.update(loyaltyReferrals)
		.set({ status: 'credited', creditedAt: input.now })
		.where(
			and(
				eq(loyaltyReferrals.id, referral.id),
				eq(loyaltyReferrals.status, 'pending'),
			),
		)
		.returning({ id: loyaltyReferrals.id })
	if (!claimed) return 0
	const paid = { referrer: 0, referee: 0 }
	for (const [customerId, points, side] of [
		[referral.referrerCustomerId, settings.referrerPoints, 'referrer'],
		[referral.refereeCustomerId, settings.refereePoints, 'referee'],
	] as const) {
		if (points <= 0) continue
		try {
			await post(tx, {
				customerId,
				type: 'referral',
				points,
				source: 'referral',
				sourceRef: referral.id,
				idempotencyKey: `referral:${referral.id}:${side}`,
				actor: SYSTEM_ACTOR,
				now: input.now,
			})
			paid[side] = points
		} catch (error) {
			if (error instanceof Refusal && error.failure.code === 'balance_limit') {
				continue
			}
			throw error
		}
	}
	if (paid.referrer === 0 && paid.referee === 0) {
		// Nothing could be paid (both accounts full): stay pending so a later
		// earn tries again, instead of recording a reward nobody received.
		await tx
			.update(loyaltyReferrals)
			.set({ status: 'pending', creditedAt: null })
			.where(eq(loyaltyReferrals.id, referral.id))
		return 0
	}
	await tx
		.update(loyaltyReferrals)
		.set({ referrerPoints: paid.referrer, refereePoints: paid.referee })
		.where(eq(loyaltyReferrals.id, referral.id))
	return paid.referee
}
