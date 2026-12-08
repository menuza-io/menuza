import { isRegisteredModuleFlag, isPlanSlug, type PlanSlug } from './modules.ts'

/**
 * The flag that marks an organization as an internal test account. Demand
 * counts for Labs and feature requests leave such organizations out.
 */
export const TEST_ACCOUNT_FLAG = 'account.test'

/**
 * Markers on a feature flag (#322 Labs, #323 request pages). A flag has no
 * definition until Admin marks it; an unmarked flag is invisible to operators.
 * Pure rules shared by the App (which refuses what it must) and Admin (which
 * will not let an unsafe flag be offered).
 */

export const LABS_SCOPES = ['organization', 'member'] as const
export type LabsScope = (typeof LABS_SCOPES)[number]

export const ANNOUNCED_REASONS = ['region', 'rollout', 'plan'] as const
export type AnnouncedReason = (typeof ANNOUNCED_REASONS)[number]

export const DATA_REGIONS = ['us', 'ksa'] as const
export type DataRegion = (typeof DATA_REGIONS)[number]

export function isLabsScope(value: unknown): value is LabsScope {
	return (
		typeof value === 'string' &&
		(LABS_SCOPES as readonly string[]).includes(value)
	)
}
export function isAnnouncedReason(value: unknown): value is AnnouncedReason {
	return (
		typeof value === 'string' &&
		(ANNOUNCED_REASONS as readonly string[]).includes(value)
	)
}
export function isDataRegion(value: unknown): value is DataRegion {
	return (
		typeof value === 'string' &&
		(DATA_REGIONS as readonly string[]).includes(value)
	)
}

/** A flag key: lowercase words joined by dots, like `ordering.upsell`. */
const FLAG_KEY = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/

/**
 * Flags that can never be offered for self-service (#322): money, plans and
 * billing, where customer data lives, secrets and tokens, account state and
 * the platform's own housekeeping. Matched on the whole key so a new flag
 * under any of these words is refused too.
 */
const NEVER_SELF_SERVICE = [
	/payment/,
	/billing/,
	/subscription/,
	/stripe/,
	/checkout/,
	/refund/,
	/payout/,
	/residen/,
	/region/,
	/token/,
	/secret/,
	/password/,
	/^account\./,
	/^jobs\./,
	/^platform\./,
	/^security\./,
	/^sso\./,
	/^admin\./,
	/\.platform_fee/,
	/\.kill_switch/,
] as const

export function isNeverSelfService(flagKey: string): boolean {
	return NEVER_SELF_SERVICE.some((pattern) => pattern.test(flagKey))
}

/**
 * Whether a flag may be marked for Labs: a well-formed key, not a module (those
 * are switched on the Apps page, with their plan rules), and not one of the
 * flags that must never be self-service.
 */
export function isLabsEligibleFlag(flagKey: string): boolean {
	return (
		flagKey.length <= 80 &&
		FLAG_KEY.test(flagKey) &&
		!isRegisteredModuleFlag(flagKey) &&
		!isNeverSelfService(flagKey)
	)
}

/** A stored JSON list of strings; anything else is "no list" (everyone). */
export function parseStringList(
	raw: string | null | undefined,
): string[] | null {
	if (!raw) return null
	try {
		const parsed: unknown = JSON.parse(raw)
		if (!Array.isArray(parsed)) return null
		const list = parsed.filter(
			(item): item is string => typeof item === 'string',
		)
		return list.length > 0 ? list : null
	} catch {
		return null
	}
}

export type LabsDefinitionFacts = {
	key: string
	labs: boolean
	labsScope: string
	labsPlans: string | null
	labsRegions: string | null
	labsWithdrawnAt: Date | null
}

/**
 * Whether a preview is offered to an organization: marked for Labs, eligible,
 * not withdrawn, and inside the plans and regions Admin chose (none chosen
 * means everyone).
 */
export function isLabsOfferedTo(
	definition: LabsDefinitionFacts,
	organization: { planSlug: PlanSlug | null; dataRegion: string },
): boolean {
	if (!definition.labs || definition.labsWithdrawnAt) return false
	if (!isLabsEligibleFlag(definition.key)) return false
	const plans = parseStringList(definition.labsPlans)
	if (plans) {
		const allowed = plans.filter(isPlanSlug)
		if (!organization.planSlug || !allowed.includes(organization.planSlug)) {
			return false
		}
	}
	const regions = parseStringList(definition.labsRegions)
	if (regions && !regions.includes(organization.dataRegion)) return false
	return true
}

export type AnnouncedFacts = {
	announced: boolean
	announcedReason: string
	announcedRegions: string | null
}

/**
 * Whether the "tell me when it is ready" page is shown to an organization:
 * announced, the feature is not open for it, and (for a region page) its data
 * region is one the page is for.
 */
export function isAnnouncedFor(
	definition: AnnouncedFacts,
	organization: { dataRegion: string; available: boolean },
): boolean {
	if (!definition.announced || organization.available) return false
	const regions = parseStringList(definition.announcedRegions)
	if (regions && !regions.includes(organization.dataRegion)) return false
	return true
}
