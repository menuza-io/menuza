import {
	LOYALTY_MAX_HELD_PER_CUSTOMER,
	LOYALTY_MAX_REWARDS,
	type LoyaltyRedemptionInitiator,
	type LoyaltyRedemptionView,
	type LoyaltyRewardView,
} from '@repo/common/loyalty'
import {
	customers,
	loyaltyAccounts,
	loyaltyProgram,
	loyaltyRedemptions,
	loyaltyRewards,
	runTenantTransaction,
	type TenantDatabase,
} from '@repo/tenant-db'
import { and, asc, count, eq } from 'drizzle-orm'
import { retryOnSqliteBusy } from '../lib/sqlite-retry.ts'
import {
	countRedemptions,
	readRedemptionViews,
} from './loyalty-redemption-views.ts'
import {
	fail,
	ok,
	postToLedger,
	Refusal,
	withRaceRetry,
	type LoyaltyResult,
} from './loyalty-service.ts'

/**
 * Loyalty slice 3: a rewards catalog and spending points on it.
 *
 *   hold     the points leave the balance now (`redeem_hold`, negative)
 *   confirm  the reward was handed over; the hold is final (no new ledger row)
 *   cancel   the points come back (`redeem_release`, positive)
 *
 * A hold is one transaction: the redemption row, the atomic balance change
 * (which refuses to go below zero) and the ledger row. A decision is one
 * conditional `UPDATE ... WHERE state = 'held'` plus, for a cancel, the release
 * row in the same transaction, so a hold is decided once and returned at most
 * once. Nothing here times out: a held redemption waits for an operator.
 *
 * Idempotency: the client key identifies the redemption (a repeat returns the
 * first result, a different customer or reward under the same key is a
 * conflict); the ledger keys `redeem:<id>:hold` and `redeem:<id>:release` make
 * each posting happen once.
 */

type Reader = Pick<TenantDatabase, 'select'>

const toReward = (
	row: typeof loyaltyRewards.$inferSelect,
): LoyaltyRewardView => ({
	id: row.id,
	name: row.name,
	description: row.description,
	pointsCost: row.pointsCost,
	status: row.status,
	updatedAt: row.updatedAt,
})

export async function listRewards(db: Reader): Promise<LoyaltyRewardView[]> {
	const rows = await db
		.select()
		.from(loyaltyRewards)
		.orderBy(
			asc(loyaltyRewards.status),
			asc(loyaltyRewards.pointsCost),
			asc(loyaltyRewards.name),
			asc(loyaltyRewards.id),
		)
		.limit(LOYALTY_MAX_REWARDS)
	return rows.map(toReward)
}

export type RewardInput = {
	/** Create only: a repeat of the same id with the same fields is a replay. */
	id?: string
	name: string
	description: string | null
	pointsCost: number
	status: LoyaltyRewardView['status']
}

export async function createReward(
	db: TenantDatabase,
	input: RewardInput,
	actor: string,
	now: number,
): Promise<LoyaltyResult<{ reward: LoyaltyRewardView; replayed: boolean }>> {
	const { id, ...fields } = input
	try {
		return await withRaceRetry(() =>
			retryOnSqliteBusy(() =>
				runTenantTransaction(
					db,
					async (
						tx,
					): Promise<
						LoyaltyResult<{ reward: LoyaltyRewardView; replayed: boolean }>
					> => {
						if (id) {
							const [existing] = await tx
								.select()
								.from(loyaltyRewards)
								.where(eq(loyaltyRewards.id, id))
							if (existing) {
								const same =
									existing.name === fields.name &&
									existing.description === fields.description &&
									existing.pointsCost === fields.pointsCost &&
									existing.status === fields.status
								return same
									? ok({ reward: toReward(existing), replayed: true })
									: fail(409, 'idempotency_conflict')
							}
						}
						// Counted inside the transaction, so two creates cannot both pass.
						const [total] = await tx
							.select({ value: count() })
							.from(loyaltyRewards)
						if ((total?.value ?? 0) >= LOYALTY_MAX_REWARDS) {
							return fail(409, 'reward_limit')
						}
						const [row] = await tx
							.insert(loyaltyRewards)
							.values({
								...(id ? { id } : {}),
								...fields,
								createdAt: now,
								updatedAt: now,
								updatedBy: actor,
							})
							.returning()
						return ok({ reward: toReward(row!), replayed: false })
					},
				),
			),
		)
	} catch (error) {
		if (error instanceof Refusal) return error.failure
		throw error
	}
}

/** Edits or archives a reward. Held redemptions keep the name and cost they had. */
export async function updateReward(
	db: TenantDatabase,
	rewardId: string,
	input: RewardInput,
	actor: string,
	now: number,
): Promise<LoyaltyResult<LoyaltyRewardView>> {
	const { id: ignoredId, ...fields } = input
	const [row] = await retryOnSqliteBusy(() =>
		db
			.update(loyaltyRewards)
			.set({ ...fields, updatedAt: now, updatedBy: actor })
			.where(eq(loyaltyRewards.id, rewardId))
			.returning(),
	)
	return row ? ok(toReward(row)) : fail(404, 'reward_not_found')
}

export type RedeemInput = {
	customerId: string
	rewardId: string
	idempotencyKey: string
	initiator: LoyaltyRedemptionInitiator
	actor: string
	now: number
}

export type RedemptionResult = {
	redemption: LoyaltyRedemptionView
	balance: number
	replayed: boolean
}

async function readView(
	db: Reader,
	redemptionId: string,
): Promise<LoyaltyRedemptionView> {
	const [row] = await readRedemptionViews(db, { id: redemptionId, limit: 1 })
	return row!
}

async function balanceOf(db: Reader, customerId: string): Promise<number> {
	const [account] = await db
		.select({ balance: loyaltyAccounts.balance })
		.from(loyaltyAccounts)
		.where(eq(loyaltyAccounts.customerId, customerId))
	return account?.balance ?? 0
}

/** Holds the points of one reward for one customer. */
export async function redeemReward(
	db: TenantDatabase,
	input: RedeemInput,
): Promise<LoyaltyResult<RedemptionResult>> {
	try {
		return await withRaceRetry(() =>
			retryOnSqliteBusy(() =>
				runTenantTransaction(
					db,
					async (tx): Promise<LoyaltyResult<RedemptionResult>> => {
						// Everything below is read inside this attempt, so a busy retry
						// never works from a program or reward saved in the meantime.
						const [previous] = await tx
							.select()
							.from(loyaltyRedemptions)
							.where(
								eq(loyaltyRedemptions.idempotencyKey, input.idempotencyKey),
							)
							.limit(1)
						if (previous) {
							if (
								previous.customerId !== input.customerId ||
								previous.rewardId !== input.rewardId
							) {
								return fail(409, 'idempotency_conflict')
							}
							return ok({
								redemption: await readView(tx, previous.id),
								balance: await balanceOf(tx, previous.customerId),
								replayed: true,
							})
						}
						const [program] = await tx
							.select({ status: loyaltyProgram.status })
							.from(loyaltyProgram)
							.where(eq(loyaltyProgram.id, 'default'))
						if (program?.status !== 'active') {
							return fail(409, 'program_inactive')
						}
						const [reward] = await tx
							.select()
							.from(loyaltyRewards)
							.where(eq(loyaltyRewards.id, input.rewardId))
						if (!reward) return fail(404, 'reward_not_found')
						if (reward.status !== 'active') return fail(409, 'reward_archived')
						const [customer] = await tx
							.select({ id: customers.id })
							.from(customers)
							.where(eq(customers.id, input.customerId))
						if (!customer) return fail(404, 'customer_not_found')

						// Bounded, so the customer window can always list every hold.
						const [held] = await tx
							.select({ value: count() })
							.from(loyaltyRedemptions)
							.where(
								and(
									eq(loyaltyRedemptions.customerId, input.customerId),
									eq(loyaltyRedemptions.state, 'held'),
								),
							)
						if ((held?.value ?? 0) >= LOYALTY_MAX_HELD_PER_CUSTOMER) {
							return fail(409, 'too_many_holds')
						}

						const [created] = await tx
							.insert(loyaltyRedemptions)
							.values({
								customerId: input.customerId,
								rewardId: reward.id,
								rewardName: reward.name,
								points: reward.pointsCost,
								initiator: input.initiator,
								idempotencyKey: input.idempotencyKey,
								createdBy: input.actor,
								createdAt: input.now,
							})
							.returning({ id: loyaltyRedemptions.id })
						// Refuses (and rolls this whole transaction back, redemption row
						// included) when the balance cannot cover the cost.
						const posted = await postToLedger(tx, {
							customerId: input.customerId,
							type: 'redeem_hold',
							points: -reward.pointsCost,
							source: 'reward',
							sourceRef: created!.id,
							idempotencyKey: `redeem:${created!.id}:hold`,
							actor: input.actor,
							now: input.now,
						})
						return ok({
							redemption: await readView(tx, created!.id),
							balance: posted.balance,
							replayed: false,
						})
					},
				),
			),
		)
	} catch (error) {
		if (error instanceof Refusal) return error.failure
		throw error
	}
}

export type DecideInput = {
	redemptionId: string
	decision: 'confirm' | 'cancel'
	actor: string
	/**
	 * Set by the customer-facing path: the redemption must belong to this
	 * customer, checked inside the transaction. Someone else's redemption answers
	 * `redemption_not_found`, the same as one that does not exist.
	 */
	customerId?: string
	/**
	 * Set by the customer-facing path with `member`: only a claim the customer
	 * started may be cancelled from the wallet. A hold staff placed for them
	 * (`operator`) answers `redemption_not_found`, so the wallet cannot release
	 * points an operator is about to hand over against.
	 */
	initiator?: LoyaltyRedemptionInitiator
	now: number
}

/**
 * Confirms (final) or cancels (points return) a held redemption, once. A
 * repeat of the same decision answers with the first result; the opposite
 * decision on a decided redemption is `redemption_decided`.
 */
export async function decideRedemption(
	db: TenantDatabase,
	input: DecideInput,
): Promise<LoyaltyResult<RedemptionResult>> {
	const target = input.decision === 'confirm' ? 'confirmed' : 'cancelled'
	try {
		return await retryOnSqliteBusy(() =>
			runTenantTransaction(
				db,
				async (tx): Promise<LoyaltyResult<RedemptionResult>> => {
					const [current] = await tx
						.select()
						.from(loyaltyRedemptions)
						.where(eq(loyaltyRedemptions.id, input.redemptionId))
					if (!current) return fail(404, 'redemption_not_found')
					if (
						(input.customerId && current.customerId !== input.customerId) ||
						(input.initiator && current.initiator !== input.initiator)
					) {
						return fail(404, 'redemption_not_found')
					}
					if (current.state !== 'held') {
						if (current.state !== target) return fail(409, 'redemption_decided')
						return ok({
							redemption: await readView(tx, current.id),
							balance: await balanceOf(tx, current.customerId),
							replayed: true,
						})
					}
					// The state check is in the statement, so of two overlapping
					// decisions exactly one changes the row.
					const changed = await tx
						.update(loyaltyRedemptions)
						.set({
							state: target,
							decidedBy: input.actor,
							decidedAt: input.now,
						})
						.where(
							and(
								eq(loyaltyRedemptions.id, current.id),
								eq(loyaltyRedemptions.state, 'held'),
							),
						)
						.returning({ id: loyaltyRedemptions.id })
					if (changed.length === 0) return fail(409, 'redemption_decided')
					let balance = await balanceOf(tx, current.customerId)
					if (input.decision === 'cancel') {
						const posted = await postToLedger(tx, {
							customerId: current.customerId,
							type: 'redeem_release',
							points: current.points,
							source: 'reward',
							sourceRef: current.id,
							idempotencyKey: `redeem:${current.id}:release`,
							actor: input.actor,
							now: input.now,
						})
						balance = posted.balance
					}
					return ok({
						redemption: await readView(tx, current.id),
						balance,
						replayed: false,
					})
				},
			),
		)
	} catch (error) {
		if (error instanceof Refusal) return error.failure
		throw error
	}
}

export async function listRedemptions(
	db: Reader,
	opts: {
		state?: LoyaltyRedemptionView['state']
		page: number
		limit: number
	},
): Promise<{ redemptions: LoyaltyRedemptionView[]; total: number }> {
	return {
		redemptions: await readRedemptionViews(db, {
			state: opts.state,
			limit: opts.limit,
			offset: (opts.page - 1) * opts.limit,
		}),
		total: await countRedemptions(db, opts.state),
	}
}
