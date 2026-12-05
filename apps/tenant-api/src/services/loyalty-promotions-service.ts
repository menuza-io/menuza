import {
	computePromotionBonus,
	LOYALTY_MAX_BALANCE,
	LOYALTY_MAX_PROMOTIONS,
	LOYALTY_MAX_RULE_POINTS,
	type LoyaltyAppliedPromotion,
	type LoyaltyPromotionInput,
	type LoyaltyPromotionView,
} from '@repo/common/loyalty'
import {
	loyaltyPromotions,
	runTenantTransaction,
	type TenantDatabase,
} from '@repo/tenant-db'
import { asc, count, eq } from 'drizzle-orm'
import { retryOnSqliteBusy } from '../lib/sqlite-retry.ts'
import {
	fail,
	ok,
	Refusal,
	withRaceRetry,
	type LoyaltyResult,
	type postToLedger,
	type Tx,
} from './loyalty-service.ts'

/**
 * Bonus-point promotions (slice 6b). Operator data (no customer id): a
 * time-boxed multiplier or flat bonus that an earn event picks up. The bonus
 * is its own `promotion` ledger row next to the `earn` row, posted in the
 * earn's transaction (`promotionBonusInTx`), with the idempotency key
 * `promo:<earn key>`. The promotion list is read again inside every
 * transaction attempt, so one edited meanwhile is seen. Stacking rule: the
 * largest live bonus wins, they never add up (see `computePromotionBonus`).
 */

type Reader = Pick<TenantDatabase, 'select'>

const SYSTEM_ACTOR = 'system'

const toView = (
	row: typeof loyaltyPromotions.$inferSelect,
): LoyaltyPromotionView => ({
	id: row.id,
	name: row.name,
	kind: row.kind,
	value: row.value,
	startsAt: row.startsAt,
	endsAt: row.endsAt,
	enabled: row.enabled,
	maxPoints: row.maxPoints,
	createdAt: row.createdAt,
	updatedAt: row.updatedAt,
})

/** Newest first, so a freshly added promotion is on top. */
export async function listPromotions(
	db: Reader,
): Promise<LoyaltyPromotionView[]> {
	const rows = await db
		.select()
		.from(loyaltyPromotions)
		.orderBy(asc(loyaltyPromotions.createdAt), asc(loyaltyPromotions.id))
		.limit(LOYALTY_MAX_PROMOTIONS)
	return rows.map(toView).reverse()
}

type Fields = Omit<LoyaltyPromotionInput, 'id'>

const sameFields = (row: typeof loyaltyPromotions.$inferSelect, f: Fields) =>
	row.name === f.name &&
	row.kind === f.kind &&
	row.value === f.value &&
	row.startsAt === f.startsAt &&
	row.endsAt === f.endsAt &&
	row.enabled === f.enabled &&
	row.maxPoints === f.maxPoints

export async function createPromotion(
	db: TenantDatabase,
	input: LoyaltyPromotionInput,
	actor: string,
	now: number,
): Promise<
	LoyaltyResult<{ promotion: LoyaltyPromotionView; replayed: boolean }>
> {
	const { id, ...fields } = input
	try {
		return await withRaceRetry(() =>
			retryOnSqliteBusy(() =>
				runTenantTransaction(db, async (tx) => {
					if (id) {
						const [existing] = await tx
							.select()
							.from(loyaltyPromotions)
							.where(eq(loyaltyPromotions.id, id))
						if (existing) {
							return sameFields(existing, fields)
								? ok({ promotion: toView(existing), replayed: true })
								: fail(409, 'idempotency_conflict')
						}
					}
					// Counted inside the transaction, so two creates cannot both pass.
					const [total] = await tx
						.select({ value: count() })
						.from(loyaltyPromotions)
					if ((total?.value ?? 0) >= LOYALTY_MAX_PROMOTIONS) {
						return fail(409, 'promotion_limit')
					}
					const [row] = await tx
						.insert(loyaltyPromotions)
						.values({
							...(id ? { id } : {}),
							...fields,
							createdAt: now,
							updatedAt: now,
							updatedBy: actor,
						})
						.returning()
					return ok({ promotion: toView(row!), replayed: false })
				}),
			),
		)
	} catch (error) {
		if (error instanceof Refusal) return error.failure
		throw error
	}
}

export async function updatePromotion(
	db: TenantDatabase,
	promotionId: string,
	input: LoyaltyPromotionInput,
	actor: string,
	now: number,
): Promise<LoyaltyResult<LoyaltyPromotionView>> {
	const { id: ignoredId, ...fields } = input
	const [row] = await retryOnSqliteBusy(() =>
		db
			.update(loyaltyPromotions)
			.set({ ...fields, updatedAt: now, updatedBy: actor })
			.where(eq(loyaltyPromotions.id, promotionId))
			.returning(),
	)
	return row ? ok(toView(row)) : fail(404, 'promotion_not_found')
}

/**
 * Deleting a promotion never changes a past award: a ledger row keeps only
 * the promotion's id, and nothing else references the row.
 */
export async function deletePromotion(
	db: TenantDatabase,
	promotionId: string,
): Promise<LoyaltyResult<{ deleted: true }>> {
	const rows = await retryOnSqliteBusy(() =>
		db
			.delete(loyaltyPromotions)
			.where(eq(loyaltyPromotions.id, promotionId))
			.returning({ id: loyaltyPromotions.id }),
	)
	return rows.length > 0
		? ok({ deleted: true as const })
		: fail(404, 'promotion_not_found')
}

/** The key of the bonus row that goes with an earn row. */
export const promotionKeyFor = (earnKey: string) => `promo:${earnKey}`

/**
 * Pays the promotion bonus for an earn that has just been posted, inside the
 * earn's transaction. The promotion list is read here (never a copy taken
 * before the transaction began). The bonus is held to the per-entry limit and
 * to what the balance can still take, so a full account never blocks the earn.
 * Returns what was paid, or null.
 */
export async function promotionBonusInTx(
	tx: Tx,
	post: typeof postToLedger,
	input: {
		customerId: string
		earnKey: string
		earned: number
		balance: number
		occurredAt: number
		now: number
	},
): Promise<LoyaltyAppliedPromotion | null> {
	const promotions = (
		await tx
			.select()
			.from(loyaltyPromotions)
			.where(eq(loyaltyPromotions.enabled, true))
			.limit(LOYALTY_MAX_PROMOTIONS)
	).map(toView)
	if (promotions.length === 0) return null
	const bonus = computePromotionBonus({
		promotions,
		earned: input.earned,
		occurredAt: input.occurredAt,
		room: Math.min(
			LOYALTY_MAX_RULE_POINTS,
			LOYALTY_MAX_BALANCE - input.balance,
		),
	})
	if (!bonus) return null
	try {
		await post(tx, {
			customerId: input.customerId,
			type: 'promotion',
			points: bonus.points,
			source: 'promotion',
			sourceRef: bonus.id,
			idempotencyKey: promotionKeyFor(input.earnKey),
			actor: SYSTEM_ACTOR,
			now: input.now,
		})
	} catch (error) {
		// A balance that filled up since the read pays no bonus; the earn stands.
		if (error instanceof Refusal && error.failure.code === 'balance_limit') {
			return null
		}
		throw error
	}
	return bonus
}
