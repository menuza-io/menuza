import { z } from 'zod'

/**
 * Loyalty (points): the shared, PII-free contract between App (operator page)
 * and tenant-api (the regional service). Slice 1 is the points ledger with
 * manual adjustments; earning rules, rewards, tiers and expiry come later.
 * Points are whole numbers. Nothing here names a person.
 */

/** Control-plane flag, default off. Only the literal `true` turns it on. */
export const LOYALTY_FLAG_KEY = 'loyalty.enabled'

export const LOYALTY_PROGRAM_STATUSES = ['paused', 'active'] as const
export const LOYALTY_UNIT_LABELS = ['points', 'stars'] as const
export const LOYALTY_ADJUSTMENT_REASONS = [
	'goodwill',
	'correction',
	'promotion',
	'other',
] as const

/** Largest single adjustment, either way. */
export const LOYALTY_MAX_ADJUSTMENT = 100_000
/** Largest balance an account may hold. */
export const LOYALTY_MAX_BALANCE = 10_000_000
export const LOYALTY_MEMBERS_PAGE_SIZE = 25
export const LOYALTY_HISTORY_LIMIT = 50

export type LoyaltyProgramStatus = (typeof LOYALTY_PROGRAM_STATUSES)[number]
export type LoyaltyUnitLabel = (typeof LOYALTY_UNIT_LABELS)[number]
export type LoyaltyAdjustmentReason =
	(typeof LOYALTY_ADJUSTMENT_REASONS)[number]

export const loyaltyProgramUpdateSchema = z.object({
	status: z.enum(LOYALTY_PROGRAM_STATUSES),
	unitLabel: z.enum(LOYALTY_UNIT_LABELS),
})

export const loyaltyAdjustmentSchema = z.object({
	points: z
		.number({ error: 'Enter a whole number of points.' })
		.int('Enter a whole number of points.')
		.refine((value) => value !== 0, { error: 'Points cannot be zero.' })
		.refine((value) => Math.abs(value) <= LOYALTY_MAX_ADJUSTMENT, {
			error: `At most ${LOYALTY_MAX_ADJUSTMENT} points at a time.`,
		}),
	reason: z.enum(LOYALTY_ADJUSTMENT_REASONS),
	/** Chosen by the client; a repeat of the same key is the same change. */
	idempotencyKey: z
		.string()
		.min(8)
		.max(64)
		.regex(/^[A-Za-z0-9_-]+$/),
})

export type LoyaltyProgramView = {
	status: LoyaltyProgramStatus
	unitLabel: LoyaltyUnitLabel
	updatedAt: number | null
}

export type LoyaltyMemberRow = {
	customerId: string
	name: string
	phone: string | null
	balance: number
	lifetimeEarned: number
}

export type LoyaltyLedgerRow = {
	id: string
	points: number
	balanceAfter: number
	reason: LoyaltyAdjustmentReason | null
	createdAt: number
}

export const LOYALTY_ERROR_CODES = [
	'program_inactive',
	'insufficient_balance',
	'balance_limit',
	'idempotency_conflict',
	'customer_not_found',
] as const
export type LoyaltyErrorCode = (typeof LOYALTY_ERROR_CODES)[number]
