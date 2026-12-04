import { z } from 'zod'

/**
 * Loyalty (points): the shared, PII-free contract between App (operator page)
 * and tenant-api (the regional service). Slice 1 is the points ledger with
 * manual adjustments; slice 2 adds earning rules, a generic earn-event source
 * registry and a welcome bonus; rewards, tiers and expiry come later.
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

export const LOYALTY_EARN_METHODS = ['spend', 'visit'] as const
export const LOYALTY_LEDGER_TYPES = ['adjustment', 'earn', 'welcome'] as const
/** Largest points one rule step or welcome bonus may give. */
export const LOYALTY_MAX_RULE_POINTS = 100_000
/** Largest spend unit a spend rule may use (1,000,000.00 in major units). */
export const LOYALTY_MAX_SPEND_PER_MINOR = 100_000_000
/** Largest amount one earn event may report, in minor units. */
export const LOYALTY_MAX_EVENT_MINOR = 1_000_000_000_000
/** A registered source type, and the opaque reference it gives an event. */
export const LOYALTY_SOURCE_TYPE = /^[a-z][a-z0-9_]{1,31}$/
export const LOYALTY_SOURCE_REF = /^[A-Za-z0-9_:.-]{1,64}$/

/** Largest single adjustment, either way. */
export const LOYALTY_MAX_ADJUSTMENT = 100_000
/** Largest balance an account may hold. */
export const LOYALTY_MAX_BALANCE = 10_000_000
export const LOYALTY_MEMBERS_PAGE_SIZE = 25
export const LOYALTY_HISTORY_LIMIT = 50

export type LoyaltyEarnMethod = (typeof LOYALTY_EARN_METHODS)[number]
export type LoyaltyLedgerType = (typeof LOYALTY_LEDGER_TYPES)[number]
export type LoyaltyProgramStatus = (typeof LOYALTY_PROGRAM_STATUSES)[number]
export type LoyaltyUnitLabel = (typeof LOYALTY_UNIT_LABELS)[number]
export type LoyaltyAdjustmentReason =
	(typeof LOYALTY_ADJUSTMENT_REASONS)[number]

const rulePoints = z
	.number({ error: 'Enter a whole number of points.' })
	.int('Enter a whole number of points.')
	.min(1, 'Enter at least 1 point.')
	.max(LOYALTY_MAX_RULE_POINTS, `At most ${LOYALTY_MAX_RULE_POINTS} points.`)

export const loyaltyCurrencySchema = z
	.string()
	.regex(/^[A-Z]{3}$/, 'Use a three-letter currency code, such as USD.')

export const loyaltyProgramUpdateSchema = z
	.object({
		status: z.enum(LOYALTY_PROGRAM_STATUSES),
		unitLabel: z.enum(LOYALTY_UNIT_LABELS),
		earnMethod: z.enum(LOYALTY_EARN_METHODS),
		earnPoints: rulePoints,
		earnPerMinor: z.number().int().min(1).max(LOYALTY_MAX_SPEND_PER_MINOR),
		currency: loyaltyCurrencySchema.nullable(),
		minimumSpendMinor: z.number().int().min(0).max(LOYALTY_MAX_SPEND_PER_MINOR),
		timeZone: z.string().min(1).max(64).refine(isValidTimeZone, {
			error: 'Unknown time zone.',
		}),
		/** One-time points for a new member; 0 is off. */
		welcomePoints: z.number().int().min(0).max(LOYALTY_MAX_RULE_POINTS),
	})
	.superRefine((value, ctx) => {
		if (value.earnMethod === 'spend' && value.currency === null) {
			ctx.addIssue({
				code: 'custom',
				path: ['currency'],
				message: 'A spend rule needs a currency.',
			})
		}
	})

/** True for an IANA zone name the runtime knows. */
export function isValidTimeZone(zone: string): boolean {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: zone })
		return true
	} catch {
		return false
	}
}

/** The local calendar day (YYYY-MM-DD) of an instant in a time zone. */
export function localDay(atMs: number, timeZone: string): string {
	return new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
	}).format(new Date(atMs))
}

/**
 * Points an event earns. Pure: the same rule and facts always give the same
 * answer. Spend rounds down once per event; visit is a flat amount.
 */
export function earnedPoints(
	rule: {
		earnMethod: LoyaltyEarnMethod
		earnPoints: number
		earnPerMinor: number
		minimumSpendMinor: number
	},
	amountMinor: number,
): number {
	if (rule.earnMethod === 'visit') return rule.earnPoints
	// BigInt throws on a fraction or NaN: refuse anything but a safe integer.
	if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return 0
	if (amountMinor < rule.minimumSpendMinor) return 0
	// BigInt keeps `amount * points` exact for any amount the contract allows.
	const raw =
		(BigInt(amountMinor) * BigInt(rule.earnPoints)) / BigInt(rule.earnPerMinor)
	return Number(
		raw > BigInt(LOYALTY_MAX_RULE_POINTS) ? LOYALTY_MAX_RULE_POINTS : raw,
	)
}

/** A finished event a source reports; the service re-reads it, never trusts a client. */
export const loyaltyEarnRequestSchema = z.object({
	source: z.string().regex(LOYALTY_SOURCE_TYPE),
	sourceRef: z.string().regex(LOYALTY_SOURCE_REF),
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
	earnMethod: LoyaltyEarnMethod
	earnPoints: number
	earnPerMinor: number
	currency: string | null
	minimumSpendMinor: number
	timeZone: string
	welcomePoints: number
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
	type: LoyaltyLedgerType
	reason: LoyaltyAdjustmentReason | null
	source: string | null
	createdAt: number
}

export const LOYALTY_ERROR_CODES = [
	'program_inactive',
	'insufficient_balance',
	'balance_limit',
	'idempotency_conflict',
	'customer_not_found',
	'unknown_source',
	'source_event_not_found',
	'source_event_open',
	'already_welcomed',
	'welcome_off',
] as const
export type LoyaltyErrorCode = (typeof LOYALTY_ERROR_CODES)[number]

/** What an earn call did. `skipped` writes nothing and says why. */
export const LOYALTY_SKIP_REASONS = [
	'program_inactive',
	'no_customer',
	'currency_mismatch',
	'below_minimum',
	'already_visited_today',
	'cancelled',
	'invalid_event',
] as const
export type LoyaltySkipReason = (typeof LOYALTY_SKIP_REASONS)[number]
