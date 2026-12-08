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
 */
export async function recordOrganizationPlanModules({
	organizationId,
	modules,
	now = new Date(),
}: {
	organizationId: string
	modules: readonly ModuleKey[]
	now?: Date
}): Promise<PlanModulesChange> {
	const [org] = await db
		.select({ planModules: Organization.planModules })
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	const previous = parseStoredPlanModules(org?.planModules)
	const next = MODULE_KEYS.filter((key) => modules.includes(key))
	const lost = modulesLostByPlanChange(previous, next)
	const gained = next.filter((key) => !(previous ?? []).includes(key))
	await db
		.update(Organization)
		.set({ planModules: JSON.stringify(next), planModulesSyncedAt: now })
		.where(eq(Organization.id, organizationId))
	if (lost.length > 0) {
		await startReadOnlyWindows(organizationId, lost, now)
	}
	if (next.length > 0) {
		await db
			.update(OrganizationModule)
			.set({ readOnlyUntil: null })
			.where(
				and(
					eq(OrganizationModule.organizationId, organizationId),
					inArray(OrganizationModule.module, flagsOfModules(next)),
					sql`${OrganizationModule.readOnlyUntil} is not null`,
				),
			)
	}
	return { previous, next, lost, gained }
}

/**
 * Starts the 30-day read-only window on every enabled switch of these modules
 * that has none yet. A window already running is left alone.
 */
export async function startReadOnlyWindows(
	organizationId: string,
	lost: readonly ModuleKey[],
	now: Date,
): Promise<number> {
	const until = new Date(now.getTime() + MODULE_READ_ONLY_MS)
	const started = await db
		.update(OrganizationModule)
		.set({ readOnlyUntil: until })
		.where(
			and(
				eq(OrganizationModule.organizationId, organizationId),
				inArray(OrganizationModule.module, flagsOfModules(lost)),
				eq(OrganizationModule.enabled, true),
				isNull(OrganizationModule.readOnlyUntil),
			),
		)
		.returning({ module: OrganizationModule.module })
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
	return started.length
}
