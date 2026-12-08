import {
	MODULE_KEYS,
	MODULE_READ_ONLY_MS,
	getModuleDefinition,
	modulesLostByPlanChange,
	parsePlanModules,
	parseStoredPlanModules,
	planSlugForName,
	type ModuleKey,
	type PlanModuleSet,
} from '@repo/common/modules'
import {
	and,
	db,
	eq,
	inArray,
	isNull,
	Organization,
	OrganizationModule,
	sql,
} from '@repo/database'

type SQL = ReturnType<typeof sql>
import { recordOrganizationEvent } from '#app/utils/organization-events.server.ts'

type ProductLike = {
	id: string
	name: string
	metadata?: Record<string, string> | null
}

/** The modules each plan product includes (product metadata, else the default registry). */
export function planModuleSetsFromProducts(
	products: readonly ProductLike[],
): PlanModuleSet[] {
	const sets: PlanModuleSet[] = []
	for (const product of products) {
		const slug = planSlugForName(product.name)
		if (!slug) continue
		sets.push({
			slug,
			productId: product.id,
			name: product.name,
			modules: parsePlanModules({
				metadata: product.metadata ?? null,
				name: product.name,
			}),
		})
	}
	return sets
}

/** A module's master flag and every sub-feature flag (the rows that carry its switch). */
export function flagsOfModules(keys: readonly ModuleKey[]): string[] {
	return keys.flatMap((key) => {
		const definition = getModuleDefinition(key)
		return [definition.masterFlag, ...definition.subFeatures.map((s) => s.flag)]
	})
}

export type PlanModulesChange = {
	previous: ModuleKey[] | null
	next: ModuleKey[]
	lost: ModuleKey[]
	gained: ModuleKey[]
}

/**
 * What a caller that worked from an older read of the organization still
 * expects to be true when it writes. Checked inside the write itself, so a
 * webhook that changed the subscription in between wins and the stale caller
 * writes nothing. The Stripe webhook is the authority and passes none.
 */
export type PlanSyncExpectation = {
	planName?: string | null
	stripeProductId?: string | null
	stripeSubscriptionId?: string | null
	/** The cache must still be unknown (never synced). */
	onlyIfUnknown?: boolean
}

function expectationCondition(expect: PlanSyncExpectation | undefined) {
	const conditions: SQL[] = []
	if (!expect) return conditions
	if (expect.planName !== undefined) {
		conditions.push(
			expect.planName === null
				? isNull(Organization.planName)
				: eq(Organization.planName, expect.planName),
		)
	}
	if (expect.stripeProductId !== undefined) {
		conditions.push(
			expect.stripeProductId === null
				? isNull(Organization.stripeProductId)
				: eq(Organization.stripeProductId, expect.stripeProductId),
		)
	}
	if (expect.stripeSubscriptionId !== undefined) {
		conditions.push(
			expect.stripeSubscriptionId === null
				? isNull(Organization.stripeSubscriptionId)
				: eq(Organization.stripeSubscriptionId, expect.stripeSubscriptionId),
		)
	}
	if (expect.onlyIfUnknown) conditions.push(isNull(Organization.planModules))
	return conditions
}

/**
 * Records the modules the organization's plan includes now and fixes the
 * read-only windows that follow from the change (#127):
 *
 * - a module the plan stopped including that the organization had switched on
 *   starts a 30-day read-only window (data stays visible, actions are refused);
 * - a module the plan includes again clears its window.
 *
 * Idempotent: the same modules written again change nothing (a window already
 * running keeps its original end), so a retried webhook or job is harmless. A
 * plan that was never recorded (`previous` null) starts no window from a
 * guess. Nothing is ever deleted.
 *
 * The windows and the cache are one `db.batch` (atomic), windows first, so a
 * failure leaves nothing half done for a retry to miss. Every statement
 * repeats `expect` against the organization row, so a caller working from a
 * stale read changes nothing; the result is then null.
 */
export async function recordOrganizationPlanModules({
	organizationId,
	modules,
	now = new Date(),
	expect,
	alsoSet,
}: {
	organizationId: string
	modules: readonly ModuleKey[]
	now?: Date
	expect?: PlanSyncExpectation
	/**
	 * Organization columns written by the same atomic statement as the cache
	 * (the subscription a webhook is recording), so the subscription and its
	 * modules can never be seen apart or half applied.
	 */
	alsoSet?: Partial<typeof Organization.$inferInsert>
}): Promise<PlanModulesChange | null> {
	const [org] = await db
		.select({ planModules: Organization.planModules })
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	const previous = parseStoredPlanModules(org?.planModules)
	const next = MODULE_KEYS.filter((key) => modules.includes(key))
	const lost = modulesLostByPlanChange(previous, next)
	const gained = next.filter((key) => !(previous ?? []).includes(key))
	const conditions = expectationCondition(expect)
	const stillExpected =
		conditions.length > 0
			? sql`exists (select 1 from ${Organization} where ${Organization.id} = ${organizationId} and ${and(...conditions)})`
			: undefined
	const until = new Date(now.getTime() + MODULE_READ_ONLY_MS)
	const [startedWindows, , cached] = await db.batch([
		startWindowsQuery(organizationId, lost, until, stillExpected),
		db
			.update(OrganizationModule)
			.set({ readOnlyUntil: null })
			.where(
				and(
					eq(OrganizationModule.organizationId, organizationId),
					inArray(OrganizationModule.module, flagsOfModules(next)),
					sql`${OrganizationModule.readOnlyUntil} is not null`,
					stillExpected,
				),
			),
		db
			.update(Organization)
			.set({
				...alsoSet,
				planModules: JSON.stringify(next),
				planModulesSyncedAt: now,
			})
			.where(and(eq(Organization.id, organizationId), ...conditions))
			.returning({ id: Organization.id }),
	])
	if (cached.length === 0) return null
	await recordWindowEvents(organizationId, lost, startedWindows, until, now)
	return { previous, next, lost, gained }
}

function startWindowsQuery(
	organizationId: string,
	lost: readonly ModuleKey[],
	until: Date,
	guard?: SQL,
) {
	return db
		.update(OrganizationModule)
		.set({ readOnlyUntil: until })
		.where(
			and(
				eq(OrganizationModule.organizationId, organizationId),
				inArray(OrganizationModule.module, flagsOfModules(lost)),
				eq(OrganizationModule.enabled, true),
				isNull(OrganizationModule.readOnlyUntil),
				guard,
			),
		)
		.returning({ module: OrganizationModule.module })
}

async function recordWindowEvents(
	organizationId: string,
	lost: readonly ModuleKey[],
	started: ReadonlyArray<{ module: string }>,
	until: Date,
	now: Date,
) {
	for (const key of lost) {
		const master = getModuleDefinition(key).masterFlag
		if (started.some((row) => row.module === master)) {
			await recordOrganizationEvent({
				organizationId,
				kind: 'module_changed',
				payload: { module: key, state: 'read_only', source: 'plan_change' },
				dedupeKey: `module-read-only:${key}:${until.toISOString().slice(0, 10)}`,
				at: now,
			})
		}
	}
}

/**
 * Starts the 30-day read-only window on every enabled switch of these modules
 * that has none yet. A window already running is left alone.
 */
export async function startReadOnlyWindows(
	organizationId: string,
	lost: readonly ModuleKey[],
	now: Date,
	{ unlessPlanIncludes = false }: { unlessPlanIncludes?: boolean } = {},
): Promise<number> {
	const until = new Date(now.getTime() + MODULE_READ_ONLY_MS)
	// The daily job decided from a read: with `unlessPlanIncludes` each start
	// repeats "the cached plan still excludes this module" in the statement, so
	// an upgrade that committed in between starts no window and no event.
	const groups = unlessPlanIncludes
		? lost.map((key) => [key] as const)
		: ([lost] as const)
	let total = 0
	for (const group of groups) {
		const guard = unlessPlanIncludes
			? sql`not exists (select 1 from ${Organization} where ${Organization.id} = ${organizationId} and ${Organization.planModules} like ${`%"${group[0]}"%`})`
			: undefined
		const started = await startWindowsQuery(organizationId, group, until, guard)
		await recordWindowEvents(organizationId, group, started, until, now)
		total += started.length
	}
	return total
}
