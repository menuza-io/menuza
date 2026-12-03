/**
 * Modules and plans (#127). ONE registry says which feature flags are a
 * "module" (a master flag plus boolean sub-features), which plan includes it by
 * default, and how a module's state is worked out. Pure code: no I/O, no UI
 * strings other than the English defaults Admin and emails use (the App maps
 * `ModuleKey` to Lingui messages).
 *
 * How a module is resolved (`resolveModule`):
 *
 * 1. An **Admin override** is a `ConfigFlag` row for the module's flag key
 *    (user, organization or system level, the one `getFeatureFlag` already
 *    finds). Literal `true` is on, anything else that is set is off, and it
 *    wins over everything: "Set by Menuza".
 * 2. Else the organization's own switch (`OrganizationModule.enabled`) turns
 *    it on, but only while the plan includes it. A module the plan no longer
 *    includes stays readable until `readOnlyUntil` (30 days after the
 *    downgrade), then it is off.
 *
 * Only a literal `true` ever counts, and a sub-feature needs its master.
 * Unregistered flag keys are never touched by any of this.
 */

export const MODULE_KEYS = [
	'reservations',
	'staffing',
	'inventory',
	'loyalty',
	'discounts',
	'qr_ordering',
	'print_shop',
] as const
export type ModuleKey = (typeof MODULE_KEYS)[number]

/**
 * Plans in order from lowest to highest. A product's slug is its lower-cased
 * name (`Base`, `Plus`), the same way `getPlansAndPrices` finds them.
 */
export const PLAN_SLUGS = ['base', 'plus'] as const
export type PlanSlug = (typeof PLAN_SLUGS)[number]

/**
 * The plan a manual trial (no subscription yet, inside the trial days) can use
 * every module of: the top plan, so a restaurant can try everything it might
 * buy. A Stripe trial uses the modules of the plan being trialled.
 */
export const TRIAL_PLAN_SLUG: PlanSlug = 'plus'

/** Days a module stays readable after the plan stops including it. */
export const MODULE_READ_ONLY_DAYS = 30
export const MODULE_READ_ONLY_MS = MODULE_READ_ONLY_DAYS * 86_400_000

/** Product metadata key that lists a plan's modules (comma separated or JSON). */
export const PLAN_MODULES_METADATA_KEY = 'modules'

export type ModuleSubFeature = {
	/** The sub-feature's flag key (a boolean flag, read through the master). */
	flag: string
	label: string
	description: string
}

export type ModuleDefinition = {
	key: ModuleKey
	/** The master flag the module's guard reads. */
	masterFlag: string
	label: string
	description: string
	/** Boolean sub-features under the master. */
	subFeatures: readonly ModuleSubFeature[]
	/**
	 * The documented default registry: plans that include the module when the
	 * product carries no `modules` metadata. Metadata always wins.
	 */
	defaultPlans: readonly PlanSlug[]
}

export const MODULES: readonly ModuleDefinition[] = [
	{
		key: 'reservations',
		masterFlag: 'reservations.enabled',
		label: 'Reservations',
		description:
			'Tables, online booking, the waitlist and a guestbook for your restaurant.',
		defaultPlans: ['plus'],
		subFeatures: [
			{
				flag: 'reservations.online',
				label: 'Online booking',
				description: 'Guests book a table from your website.',
			},
			{
				flag: 'reservations.waitlist',
				label: 'Waitlist',
				description: 'Keep a walk-in waitlist and text guests when it is time.',
			},
			{
				flag: 'reservations.payments',
				label: 'Deposits and card guarantees',
				description: 'Ask for a deposit or a card to hold a booking.',
			},
			{
				flag: 'reservations.experiences',
				label: 'Experiences',
				description: 'Sell set events such as tastings and chef tables.',
			},
			{
				flag: 'reservations.voice',
				label: 'Phone bookings',
				description: 'Let the phone assistant take bookings.',
			},
		],
	},
	{
		key: 'staffing',
		masterFlag: 'staffing.enabled',
		label: 'Staff',
		description:
			'Hiring, schedules, the time clock and labor costs for your team.',
		defaultPlans: ['plus'],
		subFeatures: [
			{
				flag: 'staffing.timeclock',
				label: 'Time clock',
				description: 'Staff clock in and out on a shared tablet.',
			},
			{
				flag: 'staffing.scheduling',
				label: 'Scheduling',
				description: 'Build weekly schedules and handle swaps.',
			},
			{
				flag: 'staffing.labor',
				label: 'Labor costs',
				description: 'See hours and labor against sales.',
			},
			{
				flag: 'staffing.hiring',
				label: 'Hiring',
				description: 'Post jobs and manage applicants.',
			},
		],
	},
	{
		key: 'inventory',
		masterFlag: 'inventory.enabled',
		label: 'Inventory',
		description:
			'Stock counts, waste, deliveries and recipe costs for the kitchen.',
		defaultPlans: ['plus'],
		subFeatures: [
			{
				flag: 'inventory.purchasing',
				label: 'Purchasing',
				description: 'Orders to suppliers and deliveries.',
			},
			{
				flag: 'inventory.recipes',
				label: 'Recipes and food cost',
				description: 'Cost every dish and use stock when you sell.',
			},
			{
				flag: 'inventory.prep',
				label: 'Prep lists',
				description: 'A daily prep plan for the kitchen.',
			},
			{
				flag: 'inventory.transfers',
				label: 'Transfers',
				description: 'Move stock between your places.',
			},
			{
				flag: 'inventory.use_by',
				label: 'Use-by dates',
				description: 'Track dates on stock and print prep labels.',
			},
			{
				flag: 'inventory.voice_counts',
				label: 'Count by voice',
				description: 'Speak the numbers while you count.',
			},
			{
				flag: 'inventory.invoice_inbox',
				label: 'Emailed invoices',
				description: 'Suppliers email invoices straight in.',
			},
			{
				flag: 'inventory.routines',
				label: 'Kitchen routines',
				description: 'Ready-made back-of-house routines.',
			},
		],
	},
	{
		key: 'loyalty',
		masterFlag: 'loyalty.enabled',
		label: 'Loyalty rewards',
		description: 'Points and rewards that bring guests back.',
		defaultPlans: ['plus'],
		subFeatures: [
			{
				flag: 'loyalty.redemption',
				label: 'Redeem rewards',
				description: 'Guests spend their points on rewards.',
			},
			{
				flag: 'loyalty.referrals',
				label: 'Referrals',
				description: 'Reward guests who bring a friend.',
			},
		],
	},
	{
		key: 'discounts',
		masterFlag: 'discounts.enabled',
		label: 'Discounts and coupons',
		description: 'Automatic discounts, coupon codes and till discounts.',
		defaultPlans: ['base', 'plus'],
		subFeatures: [
			{
				flag: 'discounts.automatic',
				label: 'Automatic discounts',
				description: 'Deals that apply on their own.',
			},
			{
				flag: 'discounts.coupons',
				label: 'Coupon codes',
				description: 'Codes guests type at checkout.',
			},
		],
	},
	{
		key: 'qr_ordering',
		masterFlag: 'qr_ordering.enabled',
		label: 'QR ordering',
		description: 'Guests scan a table code to order, and order-ahead posters.',
		defaultPlans: ['base', 'plus'],
		subFeatures: [
			{
				flag: 'qr_ordering.dine_in',
				label: 'Table tabs',
				description: 'Guests order and pay from the table.',
			},
			{
				flag: 'qr_ordering.online',
				label: 'Order ahead posters',
				description: 'A poster code that opens online ordering.',
			},
		],
	},
	{
		key: 'print_shop',
		masterFlag: 'print_shop.enabled',
		label: 'Print shop',
		description:
			'Table cards, menus and posters in your brand, as PDFs or shipped.',
		defaultPlans: ['plus'],
		subFeatures: [
			{
				flag: 'print_shop.shipping',
				label: 'Shipped prints',
				description: 'Order printed pieces to your door.',
			},
			{
				flag: 'print_shop.canva',
				label: 'Canva',
				description: 'Import designs from Canva and send prints to it.',
			},
		],
	},
]

const MODULE_BY_KEY = new Map<string, ModuleDefinition>(
	MODULES.map((module) => [module.key, module]),
)
const MODULE_BY_FLAG = new Map<
	string,
	{ module: ModuleDefinition; master: boolean }
>()
for (const module of MODULES) {
	MODULE_BY_FLAG.set(module.masterFlag, { module, master: true })
	for (const sub of module.subFeatures) {
		MODULE_BY_FLAG.set(sub.flag, { module, master: false })
	}
}

export function isModuleKey(value: unknown): value is ModuleKey {
	return typeof value === 'string' && MODULE_BY_KEY.has(value)
}

export function getModuleDefinition(key: ModuleKey): ModuleDefinition {
	return MODULE_BY_KEY.get(key)!
}

/** The module a flag key belongs to (its master or one of its sub-features). */
export function moduleForFlag(
	flagKey: string,
): { module: ModuleDefinition; master: boolean } | null {
	return MODULE_BY_FLAG.get(flagKey) ?? null
}

export function isRegisteredModuleFlag(flagKey: string): boolean {
	return MODULE_BY_FLAG.has(flagKey)
}

export function isPlanSlug(value: unknown): value is PlanSlug {
	return (
		typeof value === 'string' &&
		(PLAN_SLUGS as readonly string[]).includes(value)
	)
}

/** `Base` -> `base`; null for a product that is not one of the plans. */
export function planSlugForName(
	name: string | null | undefined,
): PlanSlug | null {
	const slug = name?.trim().toLowerCase()
	return isPlanSlug(slug) ? slug : null
}

export function planRank(slug: PlanSlug | null): number {
	return slug === null ? -1 : PLAN_SLUGS.indexOf(slug)
}

/** The default registry: modules a plan includes when it has no metadata. */
export function defaultPlanModules(slug: PlanSlug): ModuleKey[] {
	return MODULES.filter((module) => module.defaultPlans.includes(slug)).map(
		(module) => module.key,
	)
}

/**
 * The modules a payment product includes. Metadata `modules` (a comma
 * separated list, or a JSON array) is exact: unknown keys are dropped, an empty
 * value or `none` is no modules. A product without the key falls back to the
 * default registry for its plan slug, and a product that is not a known plan
 * includes no module (never a paid module by accident).
 */
export function parsePlanModules(input: {
	metadata?: Record<string, string> | null
	name?: string | null
}): ModuleKey[] {
	const raw = input.metadata?.[PLAN_MODULES_METADATA_KEY]
	if (raw === undefined || raw === null) {
		const slug = planSlugForName(input.name)
		return slug ? defaultPlanModules(slug) : []
	}
	const text = String(raw).trim()
	let items: unknown[] = []
	if (text.startsWith('[')) {
		try {
			const parsed: unknown = JSON.parse(text)
			items = Array.isArray(parsed) ? parsed : []
		} catch {
			items = []
		}
	} else {
		items = text.split(',')
	}
	const keys = new Set<ModuleKey>()
	for (const item of items) {
		const key = typeof item === 'string' ? item.trim().toLowerCase() : ''
		if (isModuleKey(key)) keys.add(key)
	}
	return MODULE_KEYS.filter((key) => keys.has(key))
}

/** Reads a stored `Organization.planModules` JSON value; unknown keys dropped. */
export function parseStoredPlanModules(
	raw: string | null | undefined,
): ModuleKey[] | null {
	if (raw === null || raw === undefined) return null
	try {
		const parsed: unknown = JSON.parse(raw)
		if (!Array.isArray(parsed)) return null
		return MODULE_KEYS.filter((key) => parsed.includes(key))
	} catch {
		return null
	}
}

export type ModuleState = 'on' | 'read_only' | 'off'
export type ModuleSource =
	| 'override_on' // Admin turned it on ("Set by Menuza")
	| 'override_off' // Admin turned it off (wins over the plan)
	| 'plan' // the plan includes it and the organization switched it on
	| 'read_only' // the plan stopped including it; readable until readOnlyUntil
	| 'not_in_plan' // the plan does not include it
	| 'switched_off' // in the plan, the organization has not switched it on

export type ModuleResolution = {
	state: ModuleState
	source: ModuleSource
	/** Set while `state` is `read_only`. */
	readOnlyUntil: Date | null
}

export type ModuleRowFacts = {
	enabled: boolean
	readOnlyUntil: Date | null
}

/**
 * The one resolution rule. `override` is the raw Admin `ConfigFlag` value
 * (`null`: none set). `included` is whether the plan (or the trial plan)
 * includes the module.
 */
export function resolveModule(input: {
	override: unknown
	row: ModuleRowFacts | null
	included: boolean
	now?: Date
}): ModuleResolution {
	const now = input.now ?? new Date()
	if (input.override !== null && input.override !== undefined) {
		return input.override === true
			? { state: 'on', source: 'override_on', readOnlyUntil: null }
			: { state: 'off', source: 'override_off', readOnlyUntil: null }
	}
	const enabled = input.row?.enabled === true
	if (input.included) {
		return enabled
			? { state: 'on', source: 'plan', readOnlyUntil: null }
			: { state: 'off', source: 'switched_off', readOnlyUntil: null }
	}
	const until = input.row?.readOnlyUntil ?? null
	if (enabled && until && until.getTime() > now.getTime()) {
		return { state: 'read_only', source: 'read_only', readOnlyUntil: until }
	}
	return { state: 'off', source: 'not_in_plan', readOnlyUntil: null }
}

/** A module is "used" (never prompted to upgrade) while it is on or readable. */
export function isModuleInUse(resolution: ModuleResolution): boolean {
	return resolution.state !== 'off'
}

// ---------------------------------------------------------------------------
// Plans: comparison, upgrade targets and lock marks
// ---------------------------------------------------------------------------

export type PlanModuleSet = {
	slug: PlanSlug
	/** The product's own name, for display. */
	name: string
	modules: readonly ModuleKey[]
}

/** The plan with the fewest modules above the current rank that includes `key`. */
export function planIncludingModule(
	plans: readonly PlanModuleSet[],
	key: ModuleKey,
	currentSlug: PlanSlug | null = null,
): PlanModuleSet | null {
	const above = [...plans]
		.filter((plan) => planRank(plan.slug) > planRank(currentSlug))
		.sort((a, b) => planRank(a.slug) - planRank(b.slug))
	return above.find((plan) => plan.modules.includes(key)) ?? null
}

export type ComparisonTable = {
	plans: Array<{ slug: PlanSlug; name: string }>
	rows: Array<{
		key: ModuleKey
		label: string
		included: Record<PlanSlug, boolean>
	}>
}

/** Every module as a row, every plan as a column. */
export function buildComparisonTable(
	plans: readonly PlanModuleSet[],
): ComparisonTable {
	const sorted = [...plans].sort((a, b) => planRank(a.slug) - planRank(b.slug))
	return {
		plans: sorted.map((plan) => ({ slug: plan.slug, name: plan.name })),
		rows: MODULES.map((module) => ({
			key: module.key,
			label: module.label,
			included: Object.fromEntries(
				PLAN_SLUGS.map((slug) => [
					slug,
					sorted
						.find((plan) => plan.slug === slug)
						?.modules.includes(module.key) ?? false,
				]),
			) as Record<PlanSlug, boolean>,
		})),
	}
}

export type ModuleLock = {
	key: ModuleKey
	label: string
	/** The next plan up, which includes it. */
	planSlug: PlanSlug
	planName: string
}

/**
 * The lock marks for the menu: modules the next plan up includes and the
 * organization does not use. Modules further away are hidden, a module that is
 * on (or readable) or that Admin switched off never shows a lock, and the list
 * is empty until the plan has loaded (`plans` null) so the menu never flickers.
 */
export function computeModuleLocks(input: {
	plans: readonly PlanModuleSet[] | null
	currentSlug: PlanSlug | null
	/** What the organization's plan (or its trial) includes right now. */
	effectiveModules: readonly ModuleKey[]
	resolutions: Partial<Record<ModuleKey, ModuleResolution>>
}): ModuleLock[] {
	if (!input.plans || input.plans.length === 0) return []
	const sorted = [...input.plans].sort(
		(a, b) => planRank(a.slug) - planRank(b.slug),
	)
	const next = sorted.find(
		(plan) => planRank(plan.slug) > planRank(input.currentSlug),
	)
	if (!next) return []
	const locks: ModuleLock[] = []
	for (const module of MODULES) {
		const resolution = input.resolutions[module.key]
		if (resolution && isModuleInUse(resolution)) continue
		if (resolution?.source === 'override_off') continue
		if (input.effectiveModules.includes(module.key)) continue
		if (!next.modules.includes(module.key)) continue
		locks.push({
			key: module.key,
			label: module.label,
			planSlug: next.slug,
			planName: next.name,
		})
	}
	return locks
}

/**
 * Modules whose read-only window must start because the plan no longer
 * includes them: those the previous plan included and the new one does not. A
 * previous plan of `null` means the plan was never recorded, so no window ever
 * starts from a guess.
 */
export function modulesLostByPlanChange(
	previous: readonly ModuleKey[] | null,
	next: readonly ModuleKey[],
): ModuleKey[] {
	if (previous === null) return []
	return previous.filter((key) => !next.includes(key))
}
