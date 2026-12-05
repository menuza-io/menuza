import { z } from 'zod'

/**
 * Loyalty (points): the shared, PII-free contract between App (operator page)
 * and tenant-api (the regional service). Slice 1 is the points ledger with
 * manual adjustments; slice 2 adds earning rules, a generic earn-event source
 * registry and a welcome bonus; slice 3 adds a rewards catalog and redemption
 * (hold, confirm, cancel); slice 5 adds tiers (a level from lifetime earned
 * points, with an optional earn multiplier) and points expiry; slice 6 adds
 * referrals (a share code, one bonus for each side on the friend's first earn).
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
export const LOYALTY_LEDGER_TYPES = [
	'adjustment',
	'earn',
	'welcome',
	'redeem_hold',
	'redeem_release',
	'expire',
	'referral',
	'promotion',
] as const
export const LOYALTY_REWARD_STATUSES = ['active', 'archived'] as const
/** held: points reserved. confirmed: handed over. cancelled: points returned. */
export const LOYALTY_REDEMPTION_STATES = [
	'held',
	'confirmed',
	'cancelled',
] as const
export const LOYALTY_REDEMPTION_INITIATORS = ['operator', 'member'] as const
/** Most rewards a program may hold (archived ones included). */
export const LOYALTY_MAX_REWARDS = 200
export const LOYALTY_REDEMPTIONS_PAGE_SIZE = 25
/** Most redemptions one customer may have on hold at once. */
export const LOYALTY_MAX_HELD_PER_CUSTOMER = 50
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

export type LoyaltyRewardStatus = (typeof LOYALTY_REWARD_STATUSES)[number]
export type LoyaltyRedemptionState = (typeof LOYALTY_REDEMPTION_STATES)[number]
export type LoyaltyRedemptionInitiator =
	(typeof LOYALTY_REDEMPTION_INITIATORS)[number]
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

export const loyaltyRewardInputSchema = z.object({
	/** On create only: a client-chosen id, so a retried create is one reward. */
	id: z
		.string()
		.regex(/^[A-Za-z0-9_-]{8,64}$/)
		.optional(),
	name: z
		.string()
		.trim()
		.min(1, 'Enter a name.')
		.max(80, 'At most 80 characters.'),
	description: z
		.string()
		.trim()
		.max(280, 'At most 280 characters.')
		.nullable()
		.transform((value) => (value === '' ? null : value)),
	pointsCost: z
		.number({ error: 'Enter a whole number of points.' })
		.int('Enter a whole number of points.')
		.min(1, 'Enter at least 1 point.')
		.max(LOYALTY_MAX_BALANCE, `At most ${LOYALTY_MAX_BALANCE} points.`),
	status: z.enum(LOYALTY_REWARD_STATUSES),
})

/** Spend points on a reward for one customer. */
export const loyaltyRedeemSchema = z.object({
	rewardId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
	/** Chosen by the client; a repeat of the same key is the same redemption. */
	idempotencyKey: z
		.string()
		.min(8)
		.max(64)
		.regex(/^[A-Za-z0-9_-]+$/),
})

export type LoyaltyRewardView = {
	id: string
	name: string
	description: string | null
	pointsCost: number
	status: LoyaltyRewardStatus
	updatedAt: number
}

export type LoyaltyRedemptionView = {
	id: string
	customerId: string
	customerName: string
	rewardId: string
	rewardName: string
	points: number
	state: LoyaltyRedemptionState
	initiator: LoyaltyRedemptionInitiator
	createdAt: number
	decidedAt: number | null
}

/** Most tiers a program may define. */
export const LOYALTY_MAX_TIERS = 4
export const LOYALTY_TIER_MAX_THRESHOLD = 1_000_000_000
/** Earn multiplier in basis points: 10000 is x1, 50000 is x5. */
export const LOYALTY_MULTIPLIER_ONE_BP = 10_000
export const LOYALTY_MULTIPLIER_MAX_BP = 50_000
export const LOYALTY_EXPIRY_MIN_MONTHS = 3
export const LOYALTY_EXPIRY_MAX_MONTHS = 60
/** Days of advance notice before points expire (a notice at each). */
export const LOYALTY_EXPIRY_NOTICE_DAYS = [30, 7] as const

export const loyaltyTierInputSchema = z.object({
	name: z
		.string()
		.trim()
		.min(1, 'Enter a name.')
		.max(40, 'At most 40 characters.'),
	threshold: z
		.number({ error: 'Enter a whole number of points.' })
		.int('Enter a whole number of points.')
		.min(1, 'Enter at least 1 point.')
		.max(
			LOYALTY_TIER_MAX_THRESHOLD,
			`At most ${LOYALTY_TIER_MAX_THRESHOLD} points.`,
		),
	multiplierBp: z
		.number({ error: 'Enter a multiplier from 1 to 5.' })
		.int('Enter a multiplier from 1 to 5.')
		.min(LOYALTY_MULTIPLIER_ONE_BP, 'Enter a multiplier from 1 to 5.')
		.max(LOYALTY_MULTIPLIER_MAX_BP, 'Enter a multiplier from 1 to 5.'),
})

/** The whole tier list, replaced in one save. Names and thresholds are unique. */
export const loyaltyTiersUpdateSchema = z
	.object({
		tiers: z.array(loyaltyTierInputSchema).max(LOYALTY_MAX_TIERS),
	})
	.superRefine((value, ctx) => {
		const names = new Set<string>()
		const thresholds = new Set<number>()
		value.tiers.forEach((tier, index) => {
			const name = tier.name.toLowerCase()
			if (names.has(name)) {
				ctx.addIssue({
					code: 'custom',
					path: ['tiers', index, 'name'],
					message: 'Each tier needs its own name.',
				})
			}
			names.add(name)
			if (thresholds.has(tier.threshold)) {
				ctx.addIssue({
					code: 'custom',
					path: ['tiers', index, 'threshold'],
					message: 'Each tier needs its own threshold.',
				})
			}
			thresholds.add(tier.threshold)
		})
	})

/** Points expire after this many months; null turns expiry off. */
export const loyaltyExpiryUpdateSchema = z.object({
	months: z
		.number({ error: 'Enter a whole number of months.' })
		.int('Enter a whole number of months.')
		.min(LOYALTY_EXPIRY_MIN_MONTHS, `At least ${LOYALTY_EXPIRY_MIN_MONTHS}.`)
		.max(LOYALTY_EXPIRY_MAX_MONTHS, `At most ${LOYALTY_EXPIRY_MAX_MONTHS}.`)
		.nullable(),
})

export type LoyaltyTierView = {
	id: string
	name: string
	threshold: number
	multiplierBp: number
}

/** A customer's standing: the tier reached and the next one to reach. */
export type LoyaltyTierStanding = {
	current: { name: string; multiplierBp: number } | null
	next: { name: string; threshold: number; pointsToGo: number } | null
}

/**
 * The tier a lifetime-earned total reaches. `tiers` need not be sorted. A
 * total below every threshold has no current tier. Pure.
 */
export function tierStanding(
	tiers: readonly { name: string; threshold: number; multiplierBp: number }[],
	lifetimeEarned: number,
): LoyaltyTierStanding {
	const sorted = [...tiers].sort((a, b) => a.threshold - b.threshold)
	let current: (typeof sorted)[number] | null = null
	let next: (typeof sorted)[number] | null = null
	for (const tier of sorted) {
		if (lifetimeEarned >= tier.threshold) current = tier
		else {
			next = tier
			break
		}
	}
	return {
		current: current
			? { name: current.name, multiplierBp: current.multiplierBp }
			: null,
		next: next
			? {
					name: next.name,
					threshold: next.threshold,
					pointsToGo: next.threshold - lifetimeEarned,
				}
			: null,
	}
}

/**
 * Scales the points of one earn event by a tier multiplier, rounding down and
 * never above the per-event limit. A multiplier below x1 (or not an integer)
 * counts as x1: a tier never takes points away.
 */
export function applyTierMultiplier(points: number, multiplierBp: number) {
	if (!Number.isSafeInteger(points) || points <= 0) return 0
	const bp =
		Number.isSafeInteger(multiplierBp) &&
		multiplierBp > LOYALTY_MULTIPLIER_ONE_BP
			? Math.min(multiplierBp, LOYALTY_MULTIPLIER_MAX_BP)
			: LOYALTY_MULTIPLIER_ONE_BP
	const scaled = Number(
		(BigInt(points) * BigInt(bp)) / BigInt(LOYALTY_MULTIPLIER_ONE_BP),
	)
	return Math.min(scaled, LOYALTY_MAX_RULE_POINTS)
}

/**
 * Adds whole UTC calendar months, clamping the day when the target month is
 * shorter (31 January plus one month is 28 or 29 February).
 */
export function addCalendarMonths(atMs: number, months: number): number {
	const d = new Date(atMs)
	const target = new Date(
		Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1),
	)
	const lastDay = new Date(
		Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
	).getUTCDate()
	return Date.UTC(
		target.getUTCFullYear(),
		target.getUTCMonth(),
		Math.min(d.getUTCDate(), lastDay),
		d.getUTCHours(),
		d.getUTCMinutes(),
		d.getUTCSeconds(),
		d.getUTCMilliseconds(),
	)
}

const DAY_MS = 24 * 60 * 60 * 1000

export type ExpiryEntry = {
	id: string
	type: LoyaltyLedgerType
	points: number
	createdAt: number
}

export type ExpiryLot = {
	earnedAt: number
	expiresAt: number
	remaining: number
}

export type ExpiryResult = {
	/** Points whose lot is past its expiry now. */
	expiredDue: number
	/** The newest `expiresAt` among the due lots (the period of this expiry). */
	dueThrough: number | null
	nextExpiryAt: number | null
	nextExpiryPoints: number
	expiringWithin30d: number
	expiringWithin7d: number
}

const NO_EXPIRY: ExpiryResult = {
	expiredDue: 0,
	dueThrough: null,
	nextExpiryAt: null,
	nextExpiryPoints: 0,
	expiringWithin30d: 0,
	expiringWithin7d: 0,
}

/**
 * First in, first out expiry from the ledger. Every credit (earn, welcome,
 * a positive adjustment, a returned hold) is a lot that expires `months` after
 * it was earned, but never before `months` after `enabledAt` (so switching
 * expiry on gives existing points a full period). Every debit (a hold, a
 * negative adjustment, an earlier expiry) uses up the oldest lots first. The
 * lots left are the points that can still expire; they are clamped to the
 * balance so the result never exceeds what the customer holds. Pure: the same
 * ledger always gives the same answer, which is what makes a replayed tick
 * harmless.
 */
export function computeExpiry(input: {
	months: number
	enabledAt: number | null
	entries: readonly ExpiryEntry[]
	balance: number
	now: number
}): ExpiryResult {
	const balance = Math.max(0, Math.floor(input.balance))
	if (balance === 0) return NO_EXPIRY
	const entries = [...input.entries].sort(
		(a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
	)
	// Lots are kept in the order they lapse (soonest first, then earliest
	// credited). That is the order debits use them up in, so what an `expire`
	// debit removes is always exactly the lots that were due. It differs from
	// credit order only when month-end clamping makes a later credit lapse
	// earlier, so a new lot is inserted from the end, almost always at the end.
	const lots: ExpiryLot[] = []
	// Index of the first lot that may still have points: lots before it are
	// spent, so a debit never rescans them.
	let head = 0
	for (const entry of entries) {
		if (entry.points > 0) {
			const earnedAt =
				input.enabledAt === null
					? entry.createdAt
					: Math.max(entry.createdAt, input.enabledAt)
			const lot: ExpiryLot = {
				earnedAt,
				expiresAt: addCalendarMonths(earnedAt, input.months),
				remaining: entry.points,
			}
			let at = lots.length
			while (
				at > 0 &&
				(lots[at - 1]!.expiresAt > lot.expiresAt ||
					(lots[at - 1]!.expiresAt === lot.expiresAt &&
						lots[at - 1]!.earnedAt > lot.earnedAt))
			) {
				at -= 1
			}
			lots.splice(at, 0, lot)
			head = Math.min(head, at)
		} else if (entry.points < 0) {
			let left = -entry.points
			for (let i = head; i < lots.length && left > 0; i++) {
				const lot = lots[i]!
				const take = Math.min(lot.remaining, left)
				lot.remaining -= take
				left -= take
				if (lot.remaining === 0 && i === head) head = i + 1
			}
			while (head < lots.length && lots[head]!.remaining === 0) head += 1
		}
	}
	let live = lots.filter((lot) => lot.remaining > 0)
	let excess = live.reduce((sum, lot) => sum + lot.remaining, 0) - balance
	for (const lot of live) {
		if (excess <= 0) break
		const drop = Math.min(lot.remaining, excess)
		lot.remaining -= drop
		excess -= drop
	}
	live = live.filter((lot) => lot.remaining > 0)
	live.sort((a, b) => a.expiresAt - b.expiresAt)

	const result: ExpiryResult = { ...NO_EXPIRY }
	for (const lot of live) {
		if (lot.expiresAt <= input.now) {
			result.expiredDue += lot.remaining
			result.dueThrough = Math.max(result.dueThrough ?? 0, lot.expiresAt)
			continue
		}
		result.nextExpiryAt ??= lot.expiresAt
		if (lot.expiresAt === result.nextExpiryAt) {
			result.nextExpiryPoints += lot.remaining
		}
		const left = lot.expiresAt - input.now
		if (left <= LOYALTY_EXPIRY_NOTICE_DAYS[0] * DAY_MS) {
			result.expiringWithin30d += lot.remaining
		}
		if (left <= LOYALTY_EXPIRY_NOTICE_DAYS[1] * DAY_MS) {
			result.expiringWithin7d += lot.remaining
		}
	}
	return result
}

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
	/** Points expire after this many months; null is off. */
	expiryMonths: number | null
	updatedAt: number | null
}

export type LoyaltyMemberRow = {
	customerId: string
	name: string
	phone: string | null
	balance: number
	lifetimeEarned: number
	/** The tier reached, by name; null when none (or none are defined). */
	tier: string | null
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
	'reward_not_found',
	'reward_archived',
	'reward_limit',
	'redemption_not_found',
	'redemption_decided',
	'too_many_holds',
	'referral_off',
	'referral_code_invalid',
	'referral_self',
	'referral_already_claimed',
	'referral_not_new',
	'promotion_not_found',
	'promotion_limit',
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

/**
 * The customer-facing wallet (slice 4). A customer sees only their own
 * account, so none of these carry a customer id or a name.
 */
export const LOYALTY_WALLET_PAGE_SIZE = 20
/** Newest redemptions in the wallet, plus every one still held. */
export const LOYALTY_WALLET_REDEMPTIONS_LIMIT = 20

export type LoyaltyWalletEntry = {
	id: string
	points: number
	balanceAfter: number
	type: LoyaltyLedgerType
	reason: LoyaltyAdjustmentReason | null
	createdAt: number
}

export type LoyaltyWalletRedemption = {
	id: string
	rewardId: string
	rewardName: string
	points: number
	state: LoyaltyRedemptionState
	initiator: LoyaltyRedemptionInitiator
	createdAt: number
	decidedAt: number | null
}

export type LoyaltyWalletReward = {
	id: string
	name: string
	description: string | null
	pointsCost: number
}

export type LoyaltyWallet = {
	program: { status: LoyaltyProgramStatus; unitLabel: LoyaltyUnitLabel }
	balance: number
	lifetimeEarned: number
	redemptions: LoyaltyWalletRedemption[]
	/** Null when the program has no tiers. */
	tier: LoyaltyTierStanding | null
	/**
	 * Null when expiry is off. When it is on, `nextExpiryAt` is null while the
	 * customer has nothing that can expire (for example a zero balance), so
	 * check it before showing a date.
	 */
	expiry: {
		months: number
		nextExpiryAt: number | null
		nextExpiryPoints: number
		expiringWithin30d: number
	} | null
}

/**
 * Referrals (slice 6). A customer has one share code. A friend who is new to
 * the program enters it once; when the friend first earns points, the
 * referrer and the friend each get a bonus, exactly once. No answer to a
 * customer names the other person: a referrer sees counts, a friend sees
 * nothing about who referred them.
 */
export const LOYALTY_REFERRAL_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'
export const LOYALTY_REFERRAL_CODE_LENGTH = 8
/** Most referrals one customer may bring in over the life of the program. */
export const LOYALTY_REFERRAL_MAX_PER_REFERRER = 100
export const LOYALTY_REFERRAL_STATUSES = ['pending', 'credited'] as const
export type LoyaltyReferralStatus = (typeof LOYALTY_REFERRAL_STATUSES)[number]

/**
 * Upper-cases a typed code and drops spaces and dashes. Returns null when it
 * cannot be a code (wrong length or a character outside the alphabet), so a
 * malformed value never reaches a query.
 */
export function normalizeReferralCode(raw: unknown): string | null {
	if (typeof raw !== 'string' || raw.length > 40) return null
	const typed = raw.replace(/[\s-]/g, '')
	if (typed.length !== LOYALTY_REFERRAL_CODE_LENGTH) return null
	let code = ''
	for (const ch of typed) {
		// Only ASCII letters and digits may be upper-cased: `ß` would become `SS`
		// and could match a different code.
		if (!/^[A-Za-z0-9]$/.test(ch)) return null
		const upper = ch.toUpperCase()
		if (!LOYALTY_REFERRAL_CODE_ALPHABET.includes(upper)) return null
		code += upper
	}
	return code
}

export const loyaltyReferralSettingsSchema = z.object({
	/** Points the referrer gets; 0 is none. */
	referrerPoints: z
		.number({ error: 'Enter a whole number of points.' })
		.int('Enter a whole number of points.')
		.min(0, 'Enter 0 or more.')
		.max(LOYALTY_MAX_RULE_POINTS, `At most ${LOYALTY_MAX_RULE_POINTS} points.`),
	/** Points the friend gets; 0 is none. */
	refereePoints: z
		.number({ error: 'Enter a whole number of points.' })
		.int('Enter a whole number of points.')
		.min(0, 'Enter 0 or more.')
		.max(LOYALTY_MAX_RULE_POINTS, `At most ${LOYALTY_MAX_RULE_POINTS} points.`),
})
export type LoyaltyReferralSettings = z.infer<
	typeof loyaltyReferralSettingsSchema
>

export const loyaltyReferralClaimSchema = z.object({
	code: z.string().max(40),
})

/** True when referrals are on: at least one side gets points. */
export function referralsOn(settings: LoyaltyReferralSettings): boolean {
	return settings.referrerPoints > 0 || settings.refereePoints > 0
}

/** What the operator sees: the settings and totals, never a person. */
export type LoyaltyReferralSummary = {
	settings: LoyaltyReferralSettings
	pending: number
	credited: number
	referrerPointsGranted: number
	refereePointsGranted: number
}

/** The signed-in customer's own referral card. */
export type LoyaltyWalletReferral = {
	enabled: boolean
	/** Null when referrals are off. */
	code: string | null
	referrerPoints: number
	refereePoints: number
	/** Friends this customer brought in, by state. */
	pending: number
	credited: number
	/** True when this customer already entered someone's code. */
	hasReferrer: boolean
	/** A code may still be entered: none yet and no earned points so far. */
	canClaim: boolean
}

/**
 * Bonus-point promotions (slice 6b). A promotion is a time-boxed rule applied
 * when an earn event is recorded, paid as its own `promotion` ledger row next
 * to the `earn` row.
 *
 * - `multiplier`: `value` is the total multiplier in basis points (20000 is
 *   2x, above 1x and at most 10x). The bonus is the extra points over what the
 *   event earned, rounded down.
 * - `bonus`: `value` is a flat number of extra points, once per earn event.
 *
 * Stacking: the promotions that are live at the event's time do not add up.
 * The largest bonus wins (the one created first wins a tie), so two
 * overlapping offers never compound. The bonus is worked out from the points
 * the event earned after the tier multiplier, so promotions stack on top of
 * tiers, never inside them. It never applies to the welcome bonus, referral
 * bonuses or manual adjustments.
 */
export const LOYALTY_PROMOTION_KINDS = ['multiplier', 'bonus'] as const
export type LoyaltyPromotionKind = (typeof LOYALTY_PROMOTION_KINDS)[number]
/** Most promotions a program may hold (ended and disabled ones included). */
export const LOYALTY_MAX_PROMOTIONS = 25
export const LOYALTY_PROMOTION_MAX_MULTIPLIER_BP = 100_000
export const LOYALTY_PROMOTION_MAX_FLAT_POINTS = 100_000
/** Latest instant a promotion window may name (year 9999, safe in SQLite). */
export const LOYALTY_PROMOTION_MAX_TIME = 253_402_300_799_000

const promotionTime = z
	.number({ error: 'Enter a valid date and time.' })
	.int('Enter a valid date and time.')
	.min(0, 'Enter a valid date and time.')
	.max(LOYALTY_PROMOTION_MAX_TIME, 'Enter a valid date and time.')
	.nullable()

export const loyaltyPromotionInputSchema = z
	.object({
		/** On create only: a client-chosen id, so a retried create is one promotion. */
		id: z
			.string()
			.regex(/^[A-Za-z0-9_-]{8,64}$/)
			.optional(),
		name: z
			.string()
			.trim()
			.min(1, 'Enter a name.')
			.max(80, 'At most 80 characters.'),
		kind: z.enum(LOYALTY_PROMOTION_KINDS),
		value: z
			.number({ error: 'Enter a whole number.' })
			.int('Enter a whole number.')
			.min(1, 'Enter at least 1.'),
		startsAt: promotionTime,
		endsAt: promotionTime,
		enabled: z.boolean(),
		maxPoints: z
			.number({ error: 'Enter a whole number of points.' })
			.int('Enter a whole number of points.')
			.min(1, 'Enter at least 1 point.')
			.max(
				LOYALTY_MAX_RULE_POINTS,
				`At most ${LOYALTY_MAX_RULE_POINTS} points.`,
			)
			.nullable(),
	})
	.superRefine((promotion, ctx) => {
		if (promotion.kind === 'multiplier') {
			if (
				promotion.value <= LOYALTY_MULTIPLIER_ONE_BP ||
				promotion.value > LOYALTY_PROMOTION_MAX_MULTIPLIER_BP
			) {
				ctx.addIssue({
					code: 'custom',
					path: ['value'],
					message: 'A multiplier must be above 1x and at most 10x.',
				})
			}
		} else if (promotion.value > LOYALTY_PROMOTION_MAX_FLAT_POINTS) {
			ctx.addIssue({
				code: 'custom',
				path: ['value'],
				message: `At most ${LOYALTY_PROMOTION_MAX_FLAT_POINTS} points.`,
			})
		}
		if (
			promotion.startsAt !== null &&
			promotion.endsAt !== null &&
			promotion.endsAt <= promotion.startsAt
		) {
			ctx.addIssue({
				code: 'custom',
				path: ['endsAt'],
				message: 'The promotion must end after it starts.',
			})
		}
	})
export type LoyaltyPromotionInput = z.infer<typeof loyaltyPromotionInputSchema>

export type LoyaltyPromotionView = {
	id: string
	name: string
	kind: LoyaltyPromotionKind
	value: number
	startsAt: number | null
	endsAt: number | null
	enabled: boolean
	maxPoints: number | null
	createdAt: number
	updatedAt: number
}

/** What an earn paid from a promotion: an id, a name and a point count. */
export type LoyaltyAppliedPromotion = {
	id: string
	/** Null on a replay when the promotion has been deleted since. */
	name: string | null
	points: number
}

type PromotionRule = Pick<
	LoyaltyPromotionView,
	| 'id'
	| 'name'
	| 'kind'
	| 'value'
	| 'startsAt'
	| 'endsAt'
	| 'enabled'
	| 'maxPoints'
	| 'createdAt'
>

/** Whether a promotion is running for an event that happened at `at`. */
export function promotionIsLive(promotion: PromotionRule, at: number): boolean {
	if (!promotion.enabled || !Number.isFinite(at)) return false
	if (promotion.startsAt !== null && at < promotion.startsAt) return false
	if (promotion.endsAt !== null && at >= promotion.endsAt) return false
	return true
}

/**
 * The bonus one earn gets: the largest bonus among the promotions live at
 * `occurredAt` (first created wins a tie), on top of the `earned` points
 * (already scaled by the tier). `room` is the most points that may still be
 * added (the per-entry limit and the balance limit); 0 or less means none.
 * Returns null when nothing applies.
 */
export function computePromotionBonus(input: {
	promotions: readonly PromotionRule[]
	earned: number
	occurredAt: number
	room: number
}): LoyaltyAppliedPromotion | null {
	if (!Number.isSafeInteger(input.earned) || input.earned <= 0) return null
	const room = Math.min(
		Number.isSafeInteger(input.room) ? input.room : 0,
		LOYALTY_MAX_RULE_POINTS,
	)
	if (room <= 0) return null
	let best: LoyaltyAppliedPromotion | null = null
	let bestRank = ''
	for (const promotion of input.promotions) {
		if (!promotionIsLive(promotion, input.occurredAt)) continue
		if (!Number.isSafeInteger(promotion.value) || promotion.value <= 0) continue
		let points = 0
		if (promotion.kind === 'bonus') {
			points = promotion.value
		} else if (promotion.value > LOYALTY_MULTIPLIER_ONE_BP) {
			const extraBp =
				Math.min(promotion.value, LOYALTY_PROMOTION_MAX_MULTIPLIER_BP) -
				LOYALTY_MULTIPLIER_ONE_BP
			points = Number(
				(BigInt(input.earned) * BigInt(extraBp)) /
					BigInt(LOYALTY_MULTIPLIER_ONE_BP),
			)
		}
		if (promotion.maxPoints !== null) {
			points = Math.min(points, promotion.maxPoints)
		}
		points = Math.min(points, room)
		if (points <= 0) continue
		const rank = `${String(promotion.createdAt).padStart(16, '0')}:${promotion.id}`
		if (
			!best ||
			points > best.points ||
			(points === best.points && rank < bestRank)
		) {
			best = { id: promotion.id, name: promotion.name, points }
			bestRank = rank
		}
	}
	return best
}

// ---------------------------------------------------------------------------
// Marketing hooks (slice 7): journey triggers and the broadcast audience filter
// ---------------------------------------------------------------------------

/**
 * Journey triggers started by loyalty events. They carry ids only (a customer
 * id and an event reference), never a name, a balance or a tier label.
 */
export const LOYALTY_JOURNEY_TRIGGERS = [
	'loyalty_welcome_paid',
	'loyalty_tier_reached',
	'loyalty_reward_redeemed',
	'loyalty_referral_credited',
	'loyalty_points_expiring',
] as const
export type LoyaltyJourneyTrigger = (typeof LOYALTY_JOURNEY_TRIGGERS)[number]

const audienceCount = z.number().int().min(0).max(LOYALTY_MAX_BALANCE)

/**
 * A broadcast audience narrowed by loyalty standing: a tier (a customer is in
 * the tier their lifetime earned points put them in), a balance range and a
 * minimum lifetime total. Every field is optional; a customer without an
 * account counts as zero. It only ever narrows the consent-based audience.
 */
export const loyaltyAudienceSchema = z
	.object({
		tierId: z.string().min(1).max(64).optional(),
		minBalance: audienceCount.optional(),
		maxBalance: audienceCount.optional(),
		minLifetimeEarned: audienceCount.optional(),
	})
	.strict()
	.refine(
		(rule) =>
			rule.minBalance === undefined ||
			rule.maxBalance === undefined ||
			rule.minBalance <= rule.maxBalance,
		{ error: 'invalid_balance_range', path: ['minBalance'] },
	)
export type LoyaltyAudienceFilter = z.infer<typeof loyaltyAudienceSchema>

/**
 * Reads a stored rule. `none` when there is no rule; `invalid` when something
 * is stored that cannot be read, which a sender must treat as "send to nobody"
 * (never widen the audience because a rule is damaged).
 */
export function readLoyaltyAudience(
	value: unknown,
):
	| { status: 'none' }
	| { status: 'invalid' }
	| { status: 'filter'; filter: LoyaltyAudienceFilter } {
	if (value === undefined || value === null) return { status: 'none' }
	const parsed = loyaltyAudienceSchema.safeParse(value)
	if (!parsed.success) return { status: 'invalid' }
	if (Object.keys(parsed.data).length === 0) return { status: 'none' }
	return { status: 'filter', filter: parsed.data }
}

/**
 * Classifies a stored `segmentationRules` value, the one rule both sending and
 * editing use: null, undefined and a stored JSON `null` are absent; an object
 * is rules; everything else (blank text, unparsable text, arrays, numbers,
 * booleans) is damaged and must never be read as "no restriction".
 */
export function classifyStoredRules(
	value: unknown,
):
	| { status: 'absent' }
	| { status: 'damaged' }
	| { status: 'rules'; rules: Record<string, unknown> } {
	let rules = value
	if (typeof rules === 'string') {
		try {
			rules = JSON.parse(rules)
		} catch {
			return { status: 'damaged' }
		}
	}
	if (rules === null || rules === undefined) return { status: 'absent' }
	if (typeof rules !== 'object' || Array.isArray(rules)) {
		return { status: 'damaged' }
	}
	return { status: 'rules', rules: rules as Record<string, unknown> }
}
