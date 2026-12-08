import {
	buildComparisonTable,
	computeModuleLocks,
	planIncludingModule,
	type ComparisonTable,
	type ModuleKey,
	type ModuleLock,
	type ModuleResolution,
	type PlanModuleSet,
	type PlanSlug,
} from '@repo/common/modules'
import { getModuleOverviews } from '@repo/common/modules-server'

export type ModuleCardView = {
	key: ModuleKey
	state: ModuleResolution['state']
	source: ModuleResolution['source']
	/** ISO date; set while the module is read only. */
	readOnlyUntil: string | null
	/** The plan includes it (a trial counts). */
	included: boolean
	/** The plan that would include it, for the Upgrade button; null when none. */
	upgradePlan: { slug: PlanSlug; name: string } | null
	subFeatures: Array<{
		flag: string
		state: ModuleResolution['state']
		source: ModuleResolution['source']
	}>
}

export type AppsView = {
	planName: string | null
	planSlug: PlanSlug | null
	trialing: boolean
	/** Plans and their modules came from the payment provider. */
	planLoaded: boolean
	modules: ModuleCardView[]
	comparison: ComparisonTable | null
	locks: ModuleLock[]
}

/**
 * Everything the Apps page, the menu lock marks and the upgrade sheet show,
 * from the one resolver. Plans come from the payment provider's product
 * metadata; when they could not be loaded (`plans` null) no upgrade target
 * and no lock is offered, so the menu never flickers between the two.
 */
export async function loadAppsView({
	organizationId,
	planName,
	plans,
	now = new Date(),
}: {
	organizationId: string
	planName: string | null
	plans: readonly PlanModuleSet[] | null
	now?: Date
}): Promise<AppsView> {
	const { plan, modules } = await getModuleOverviews(organizationId, now)
	const cards: ModuleCardView[] = modules.map((overview) => {
		const upgrade =
			plans && !overview.included
				? planIncludingModule(plans, overview.key, plan.planSlug)
				: null
		return {
			key: overview.key,
			state: overview.resolution.state,
			source: overview.resolution.source,
			readOnlyUntil: overview.resolution.readOnlyUntil?.toISOString() ?? null,
			included: overview.included,
			upgradePlan: upgrade ? { slug: upgrade.slug, name: upgrade.name } : null,
			subFeatures: overview.subFeatures.map((sub) => ({
				flag: sub.flag,
				state: sub.resolution.state,
				source: sub.resolution.source,
			})),
		}
	})
	const resolutions = Object.fromEntries(
		modules.map((overview) => [overview.key, overview.resolution]),
	)
	return {
		planName,
		planSlug: plan.planSlug,
		trialing: plan.trialing,
		planLoaded: plans !== null,
		modules: cards,
		comparison: plans ? buildComparisonTable(plans) : null,
		locks: computeModuleLocks({
			plans,
			currentSlug: plan.planSlug,
			effectiveModules: plan.modules,
			resolutions,
		}),
	}
}
