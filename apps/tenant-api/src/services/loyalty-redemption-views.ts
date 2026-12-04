import {
	LOYALTY_MAX_HELD_PER_CUSTOMER,
	type LoyaltyRedemptionView,
} from '@repo/common/loyalty'
import {
	customers,
	loyaltyRedemptions,
	type TenantDatabase,
} from '@repo/tenant-db'
import { and, count, desc, eq, type SQL } from 'drizzle-orm'

/**
 * Reads of redemptions for the operator screens. Kept apart from the write
 * paths so the member read in `loyalty-service.ts` can use it without an
 * import cycle.
 */

const columns = {
	id: loyaltyRedemptions.id,
	customerId: loyaltyRedemptions.customerId,
	customerName: customers.name,
	rewardId: loyaltyRedemptions.rewardId,
	rewardName: loyaltyRedemptions.rewardName,
	points: loyaltyRedemptions.points,
	state: loyaltyRedemptions.state,
	initiator: loyaltyRedemptions.initiator,
	createdAt: loyaltyRedemptions.createdAt,
	decidedAt: loyaltyRedemptions.decidedAt,
}

type Reader = Pick<TenantDatabase, 'select'>

export async function readRedemptionViews(
	db: Reader,
	opts: {
		id?: string
		customerId?: string
		state?: LoyaltyRedemptionView['state']
		limit: number
		offset?: number
	},
): Promise<LoyaltyRedemptionView[]> {
	const conditions: SQL[] = []
	if (opts.id) conditions.push(eq(loyaltyRedemptions.id, opts.id))
	if (opts.customerId) {
		conditions.push(eq(loyaltyRedemptions.customerId, opts.customerId))
	}
	if (opts.state) conditions.push(eq(loyaltyRedemptions.state, opts.state))
	return db
		.select(columns)
		.from(loyaltyRedemptions)
		.innerJoin(customers, eq(customers.id, loyaltyRedemptions.customerId))
		.where(conditions.length > 0 ? and(...conditions) : undefined)
		.orderBy(desc(loyaltyRedemptions.createdAt), desc(loyaltyRedemptions.id))
		.limit(opts.limit)
		.offset(opts.offset ?? 0)
}

export async function countRedemptions(
	db: Reader,
	state?: LoyaltyRedemptionView['state'],
): Promise<number> {
	const [row] = await db
		.select({ value: count() })
		.from(loyaltyRedemptions)
		.where(state ? eq(loyaltyRedemptions.state, state) : undefined)
	return row?.value ?? 0
}

/**
 * A customer's newest redemptions, plus every one still held however old: the
 * customer window is where a hold is decided, so a hold must never drop off it
 * behind newer rows.
 */
export async function readMemberRedemptionViews(
	db: Reader,
	customerId: string,
	limit: number,
): Promise<LoyaltyRedemptionView[]> {
	const [recent, held] = await Promise.all([
		readRedemptionViews(db, { customerId, limit }),
		readRedemptionViews(db, {
			customerId,
			state: 'held',
			limit: LOYALTY_MAX_HELD_PER_CUSTOMER,
		}),
	])
	const seen = new Set(recent.map((row) => row.id))
	return [...recent, ...held.filter((row) => !seen.has(row.id))].sort(
		(a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1),
	)
}
