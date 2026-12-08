import { requireUserId, userHasOrganizationPermission } from '@repo/auth'
import { type LoaderFunctionArgs } from 'react-router'
import { listAnnouncedFor } from '#app/utils/features/requests.server.ts'
import { loadAppsView } from '#app/utils/modules/apps-view.server.ts'
import { syncPlanModulesIfUnknown } from '#app/utils/modules/org-plan.server.ts'
import { loadPlanModuleSets } from '#app/utils/modules/plans.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import { ORG_PERMISSIONS } from '#app/utils/organization/permissions.server.ts'

/**
 * `GET /:orgSlug/module-locks` (#127): the lock marks for the menu, the plan
 * comparison and whether this member can manage billing. The menu asks for it
 * after the page has loaded, so a lock only ever appears once the plan is
 * known and never flickers between locked and unlocked. Empty while the plans
 * could not be read.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		planName: true,
		dataRegion: true,
		stripeProductId: true,
		stripeSubscriptionId: true,
		subscriptionStatus: true,
		planModules: true,
	})
	const plans = await loadPlanModuleSets()
	// A subscriber whose plan was never recorded would otherwise be shown
	// locks for modules the plan includes: record it first, as the Apps page does.
	// A failed write must not fail the sidebar request (it would replace the page
	// with an error screen): carry on with no locks while the plan is unknown, and
	// the write is tried again on the next load.
	let planKnown = true
	try {
		await syncPlanModulesIfUnknown(organization, plans)
	} catch (error) {
		planKnown = false
		console.error('Failed to record plan modules:', error)
	}
	const [view, canManageBilling, announced] = await Promise.all([
		loadAppsView({
			organizationId: organization.id,
			planName: organization.planName,
			plans,
		}),
		userHasOrganizationPermission(
			userId,
			organization.id,
			ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
		),
		// Announced features that are not open yet: "Coming soon" (#323).
		listAnnouncedFor({
			id: organization.id,
			dataRegion: organization.dataRegion,
		}),
	])
	return Response.json(
		{
			locks: planKnown ? view.locks : [],
			comparison: view.comparison,
			currentSlug: view.planSlug,
			canManageBilling,
			announced,
		},
		{ headers: { 'Cache-Control': 'private, no-store' } },
	)
}
