import {
	LOYALTY_MAX_REWARDS,
	LOYALTY_WALLET_REDEMPTIONS_LIMIT,
	tierStanding,
	type LoyaltyRedemptionView,
	type LoyaltyWallet,
	type LoyaltyWalletEntry,
	type LoyaltyWalletReward,
	type LoyaltyWalletRedemption,
} from '@repo/common/loyalty'
import {
	customers,
	loyaltyAccounts,
	loyaltyLedger,
	loyaltyRewards,
	type TenantDatabase,
} from '@repo/tenant-db'
import { asc, count, desc, eq } from 'drizzle-orm'
import { readWalletExpiry } from './loyalty-expiry-service.ts'
import { readMemberRedemptionViews } from './loyalty-redemption-views.ts'
import { fail, ok, type LoyaltyResult, readProgram } from './loyalty-service.ts'
import { listTiers } from './loyalty-tiers-service.ts'

/**
 * The customer-facing wallet (slice 4): what a signed-in customer may read of
 * their own loyalty account. Every function takes the customer id from the
 * verified token, never from the request, and selects explicit columns so a
 * name, phone or another customer's row cannot leak by accident. Redemptions
 * and cancellations go through the same services as the operator routes
 * (`redeemReward`, `decideRedemption`), with the customer id pinned.
 */

type Reader = Pick<TenantDatabase, 'select'>

export function toWalletRedemption(
	row: LoyaltyRedemptionView,
): LoyaltyWalletRedemption {
	return {
		id: row.id,
		rewardId: row.rewardId,
		rewardName: row.rewardName,
		points: row.points,
		state: row.state,
		initiator: row.initiator,
		createdAt: row.createdAt,
		decidedAt: row.decidedAt,
	}
}

export async function readWallet(
	db: TenantDatabase,
	customerId: string,
): Promise<LoyaltyResult<LoyaltyWallet>> {
	const [customer] = await db
		.select({ id: customers.id })
		.from(customers)
		.where(eq(customers.id, customerId))
		.limit(1)
	if (!customer) return fail(404, 'customer_not_found')
	const [account] = await db
		.select({
			balance: loyaltyAccounts.balance,
			lifetimeEarned: loyaltyAccounts.lifetimeEarned,
		})
		.from(loyaltyAccounts)
		.where(eq(loyaltyAccounts.customerId, customerId))
		.limit(1)
	const program = await readProgram(db)
	const redemptions = await readMemberRedemptionViews(
		db,
		customerId,
		LOYALTY_WALLET_REDEMPTIONS_LIMIT,
	)
	const lifetimeEarned = account?.lifetimeEarned ?? 0
	const tiers = await listTiers(db)
	return ok({
		program: { status: program.status, unitLabel: program.unitLabel },
		balance: account?.balance ?? 0,
		lifetimeEarned,
		redemptions: redemptions.map(toWalletRedemption),
		tier: tiers.length > 0 ? tierStanding(tiers, lifetimeEarned) : null,
		expiry: await readWalletExpiry(db, customerId, Date.now()),
	})
}

export async function readWalletHistory(
	db: Reader,
	customerId: string,
	opts: { page: number; limit: number },
): Promise<{ entries: LoyaltyWalletEntry[]; total: number }> {
	const entries = await db
		.select({
			id: loyaltyLedger.id,
			points: loyaltyLedger.points,
			balanceAfter: loyaltyLedger.balanceAfter,
			type: loyaltyLedger.type,
			reason: loyaltyLedger.reason,
			createdAt: loyaltyLedger.createdAt,
		})
		.from(loyaltyLedger)
		.where(eq(loyaltyLedger.customerId, customerId))
		.orderBy(desc(loyaltyLedger.createdAt), desc(loyaltyLedger.id))
		.limit(opts.limit)
		.offset((opts.page - 1) * opts.limit)
	const [total] = await db
		.select({ value: count() })
		.from(loyaltyLedger)
		.where(eq(loyaltyLedger.customerId, customerId))
	return { entries, total: total?.value ?? 0 }
}

/** Active rewards only: an archived reward is not on offer. */
export async function listWalletRewards(
	db: Reader,
): Promise<LoyaltyWalletReward[]> {
	return db
		.select({
			id: loyaltyRewards.id,
			name: loyaltyRewards.name,
			description: loyaltyRewards.description,
			pointsCost: loyaltyRewards.pointsCost,
		})
		.from(loyaltyRewards)
		.where(eq(loyaltyRewards.status, 'active'))
		.orderBy(
			asc(loyaltyRewards.pointsCost),
			asc(loyaltyRewards.name),
			asc(loyaltyRewards.id),
		)
		.limit(LOYALTY_MAX_REWARDS)
}
