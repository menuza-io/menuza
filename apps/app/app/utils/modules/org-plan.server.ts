import {
	parseStoredPlanModules,
	planSlugForName,
	type PlanModuleSet,
} from '@repo/common/modules'
import { effectivePlanFor } from '@repo/common/modules-server'
import { recordOrganizationPlanModules } from './plan-sync.server.ts'

type OrgPlanFacts = {
	id: string
	planName: string | null
	planModules: string | null
	stripeSubscriptionId: string | null
	subscriptionStatus: string | null
}

/**
 * The modules a plan product includes for this organization's plan, or null
 * when the plans could not be loaded or the organization has no known plan.
 */
export function modulesOfOrganizationPlan(
	organization: Pick<OrgPlanFacts, 'planName'>,
	plans: readonly PlanModuleSet[] | null,
) {
	const slug = planSlugForName(organization.planName)
	if (!plans || !slug) return null
	return plans.find((plan) => plan.slug === slug)?.modules ?? null
}

/**
 * Fills `Organization.planModules` the first time it is needed for a live
 * subscription (never synced): no read-only window can start from this, since
 * there was no previous plan to lose a module from. Later changes come from
 * the Stripe webhook and the daily module job, never from a page view.
 */
export async function syncPlanModulesIfUnknown(
	organization: OrgPlanFacts,
	plans: readonly PlanModuleSet[] | null,
	now: Date = new Date(),
) {
	if (parseStoredPlanModules(organization.planModules) !== null) return
	const plan = effectivePlanFor(
		{
			planName: organization.planName,
			planModules: null,
			subscriptionStatus: organization.subscriptionStatus,
			stripeSubscriptionId: organization.stripeSubscriptionId,
			createdAt: new Date(0),
		},
		now,
	)
	if (!plan.hasSubscription) return
	const modules = modulesOfOrganizationPlan(organization, plans)
	if (!modules) return
	await recordOrganizationPlanModules({
		organizationId: organization.id,
		modules,
		now,
	})
}
