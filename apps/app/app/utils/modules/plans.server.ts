import { type PlanModuleSet } from '@repo/common/modules'
import { getPlansAndPrices } from '#app/utils/payments.server.ts'
import { planModuleSetsFromProducts } from './plan-sync.server.ts'

const CACHE_MS = 5 * 60_000
let cached: { at: number; sets: PlanModuleSet[] } | null = null

/** Test hook: forget the cached plans. */
export function resetPlanModuleCache() {
	cached = null
}

/**
 * The plans and the modules each includes, from the payment provider's
 * product metadata (`modules`), cached for five minutes so the menu and the
 * Apps page never wait on the provider for every request. A provider failure
 * serves the last good copy, or `null` when there never was one (no lock and
 * no upgrade target is shown then).
 */
export async function loadPlanModuleSets(
	now: number = Date.now(),
): Promise<PlanModuleSet[] | null> {
	if (cached && now - cached.at < CACHE_MS) return cached.sets
	try {
		const { plans } = await getPlansAndPrices()
		const sets = planModuleSetsFromProducts(
			[plans.base, plans.plus].filter(
				(product): product is NonNullable<typeof product> => Boolean(product),
			),
		)
		cached = { at: now, sets }
		return sets
	} catch (error) {
		console.error('Failed to load plan modules:', error)
		return cached?.sets ?? null
	}
}
