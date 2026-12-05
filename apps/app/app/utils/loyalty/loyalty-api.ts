import {
	LOYALTY_ADJUSTMENT_REASONS,
	LOYALTY_EARN_METHODS,
	LOYALTY_ERROR_CODES,
	LOYALTY_LEDGER_TYPES,
	LOYALTY_PROGRAM_STATUSES,
	LOYALTY_PROMOTION_KINDS,
	LOYALTY_REDEMPTION_INITIATORS,
	LOYALTY_REDEMPTION_STATES,
	LOYALTY_REWARD_STATUSES,
	LOYALTY_UNIT_LABELS,
} from '@repo/common/loyalty'
import { z } from 'zod'

/** Shapes of the regional `/operator/loyalty` answers, checked in the browser. */
export const programSchema = z.object({
	program: z.object({
		status: z.enum(LOYALTY_PROGRAM_STATUSES),
		unitLabel: z.enum(LOYALTY_UNIT_LABELS),
		earnMethod: z.enum(LOYALTY_EARN_METHODS),
		earnPoints: z.number(),
		earnPerMinor: z.number(),
		currency: z.string().nullable(),
		minimumSpendMinor: z.number(),
		timeZone: z.string(),
		welcomePoints: z.number(),
		expiryMonths: z.number().nullable(),
		updatedAt: z.number().nullable(),
	}),
})

const memberRow = z.object({
	customerId: z.string(),
	name: z.string(),
	phone: z.string().nullable(),
	balance: z.number(),
	lifetimeEarned: z.number(),
	tier: z.string().nullable(),
})

export const membersSchema = z.object({
	members: z.array(memberRow),
	total: z.number(),
	page: z.number(),
	limit: z.number(),
})

const ledgerRow = z.object({
	id: z.string(),
	points: z.number(),
	balanceAfter: z.number(),
	type: z.enum(LOYALTY_LEDGER_TYPES),
	reason: z.enum(LOYALTY_ADJUSTMENT_REASONS).nullable(),
	source: z.string().nullable(),
	createdAt: z.number(),
})

export const rewardSchema = z.object({
	id: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	pointsCost: z.number(),
	status: z.enum(LOYALTY_REWARD_STATUSES),
	updatedAt: z.number(),
})
export const rewardsSchema = z.object({ rewards: z.array(rewardSchema) })
export const rewardResultSchema = z.object({ reward: rewardSchema })

export const redemptionSchema = z.object({
	id: z.string(),
	customerId: z.string(),
	customerName: z.string(),
	rewardId: z.string(),
	rewardName: z.string(),
	points: z.number(),
	state: z.enum(LOYALTY_REDEMPTION_STATES),
	initiator: z.enum(LOYALTY_REDEMPTION_INITIATORS),
	createdAt: z.number(),
	decidedAt: z.number().nullable(),
})
export const redemptionsSchema = z.object({
	redemptions: z.array(redemptionSchema),
	total: z.number(),
	page: z.number(),
	limit: z.number(),
})
export const redemptionResultSchema = z.object({
	redemption: redemptionSchema,
	balance: z.number(),
	replayed: z.boolean(),
})

const tierRow = z.object({
	id: z.string(),
	name: z.string(),
	threshold: z.number(),
	multiplierBp: z.number(),
})
export const tiersSchema = z.object({ tiers: z.array(tierRow) })
export const expirySchema = z.object({
	expiry: z.object({ months: z.number().nullable() }),
})
export type TierRow = z.infer<typeof tierRow>

export const referralsSchema = z.object({
	referrals: z.object({
		settings: z.object({
			referrerPoints: z.number(),
			refereePoints: z.number(),
		}),
		pending: z.number(),
		credited: z.number(),
		referrerPointsGranted: z.number(),
		refereePointsGranted: z.number(),
	}),
})
export type ReferralSummary = z.infer<typeof referralsSchema>['referrals']

export const promotionSchema = z.object({
	id: z.string(),
	name: z.string(),
	kind: z.enum(LOYALTY_PROMOTION_KINDS),
	value: z.number(),
	startsAt: z.number().nullable(),
	endsAt: z.number().nullable(),
	enabled: z.boolean(),
	maxPoints: z.number().nullable(),
	createdAt: z.number(),
	updatedAt: z.number(),
})
export const promotionsSchema = z.object({
	promotions: z.array(promotionSchema),
})
export const promotionResultSchema = z.object({ promotion: promotionSchema })
export type PromotionRow = z.infer<typeof promotionSchema>

export const memberDetailSchema = z.object({
	member: memberRow.extend({
		tierStanding: z.object({
			current: z
				.object({ name: z.string(), multiplierBp: z.number() })
				.nullable(),
			next: z
				.object({
					name: z.string(),
					threshold: z.number(),
					pointsToGo: z.number(),
				})
				.nullable(),
		}),
		history: z.array(ledgerRow),
		redemptions: z.array(redemptionSchema),
	}),
})

export const adjustResultSchema = z.object({
	balance: z.number(),
	replayed: z.boolean(),
	entry: ledgerRow,
})

export type MemberRow = z.infer<typeof memberRow>
export type RewardRow = z.infer<typeof rewardSchema>
export type RedemptionRow = z.infer<typeof redemptionSchema>
export type LedgerRow = z.infer<typeof ledgerRow>

/** The error code of a failed answer, when it is one the page can explain. */
export function knownErrorCode(
	body: unknown,
): (typeof LOYALTY_ERROR_CODES)[number] | null {
	const parsed = z.object({ error: z.string() }).safeParse(body)
	if (!parsed.success) return null
	return LOYALTY_ERROR_CODES.find((code) => code === parsed.data.error) ?? null
}
