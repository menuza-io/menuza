import { msg, Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { requireUserId, userHasOrganizationPermission } from '@repo/auth'
import { moduleForFlag } from '@repo/common/modules'
import { AnnotatedLayout, AnnotatedSection } from '@repo/ui/annotated-layout'
import { Card, CardContent } from '@repo/ui/card'
import {
	data,
	useFetcher,
	useLoaderData,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
} from 'react-router'
import { ModuleCard } from '#app/components/modules/module-card.tsx'
import { PlanComparisonTable } from '#app/components/modules/plan-comparison-table.tsx'
import { loadAppsView } from '#app/utils/modules/apps-view.server.ts'
import { syncPlanModulesIfUnknown } from '#app/utils/modules/org-plan.server.ts'
import { loadPlanModuleSets } from '#app/utils/modules/plans.server.ts'
import {
	MODULE_SWITCH_STATUS,
	setModuleEnabled,
} from '#app/utils/modules/switch.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	ORG_PERMISSIONS,
	requireUserWithOrganizationPermission,
} from '#app/utils/organization/permissions.server.ts'

/**
 * Settings, Apps (#127): one card per module with its state and switch. A
 * module the plan includes is switched by an admin (`update:settings:any`);
 * one it does not include shows Upgrade, and the server refuses the switch.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
		planName: true,
		stripeProductId: true,
		stripeSubscriptionId: true,
		subscriptionStatus: true,
		planModules: true,
	})
	const plans = await loadPlanModuleSets()
	await syncPlanModulesIfUnknown(organization, plans)
	const [view, canManage] = await Promise.all([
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
	])
	return {
		orgSlug: organization.slug,
		view,
		// Billing actions need the same permission as switching modules.
		canManage,
		canManageBilling: canManage,
	}
}

export async function action({ request, params }: ActionFunctionArgs) {
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
	})
	const actorId = await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	const form = await request.formData()
	if (form.get('intent') !== 'switch') {
		return data({ error: 'invalid_intent' }, { status: 400 })
	}
	const flag = form.get('flag')
	const enabled = form.get('enabled')
	if (typeof flag !== 'string' || (enabled !== 'true' && enabled !== 'false')) {
		return data({ error: 'invalid_request' }, { status: 400 })
	}
	const result = await setModuleEnabled({
		organizationId: organization.id,
		flag,
		enabled: enabled === 'true',
		actorId,
		request,
	})
	if (!result.ok) {
		return data(
			{ error: result.refusal, flag },
			{ status: MODULE_SWITCH_STATUS[result.refusal] },
		)
	}
	return { ok: true, flag, enabled: result.enabled }
}

export default function AppsSettings() {
	const { orgSlug, view, canManage, canManageBilling } =
		useLoaderData<typeof loader>()
	const { _ } = useLingui()
	const fetcher = useFetcher<typeof action>()

	const refusalCopy: Record<string, string> = {
		set_by_menuza: _(msg`Menuza controls this one for your restaurant.`),
		not_in_plan: _(
			msg`Your plan does not include this. Upgrade to turn it on.`,
		),
		master_required: _(msg`Turn the module on first.`),
		module_read_only: _(
			msg`Your plan no longer includes this, so it can only be turned off.`,
		),
		unknown_module: _(msg`That setting is not available.`),
	}

	function toggle(flag: string, enabled: boolean) {
		void fetcher.submit(
			{ intent: 'switch', flag, enabled: String(enabled) },
			{ method: 'post' },
		)
	}
	const result = fetcher.data
	const refusal =
		result && 'error' in result && typeof result.error === 'string'
			? result.error
			: null
	const refusedFlag =
		result && 'flag' in result && typeof result.flag === 'string'
			? result.flag
			: null

	return (
		<AnnotatedLayout>
			<AnnotatedSection
				title={<Trans>Apps</Trans>}
				description={
					<Trans>
						Turn on the parts of Menuza your plan includes. Turning one off
						hides it and keeps everything you entered.
					</Trans>
				}
			>
				<div className="flex flex-col gap-4">
					{view.modules.map((module) => {
						const own =
							refusal !== null &&
							refusedFlag !== null &&
							moduleForFlag(refusedFlag)?.module.key === module.key
						return (
							<ModuleCard
								key={module.key}
								orgSlug={orgSlug}
								view={module}
								canManage={canManage}
								canManageBilling={canManageBilling}
								onToggle={toggle}
								pendingFlag={
									fetcher.state !== 'idle'
										? (fetcher.formData?.get('flag') as string | null)
										: null
								}
								error={own ? (refusalCopy[refusal] ?? null) : null}
							/>
						)
					})}
				</div>
			</AnnotatedSection>
			{view.comparison ? (
				<AnnotatedSection
					title={<Trans>Compare plans</Trans>}
					description={<Trans>Every module against every plan.</Trans>}
				>
					<Card>
						<CardContent className="p-0">
							<PlanComparisonTable
								table={view.comparison}
								currentSlug={view.planSlug}
							/>
						</CardContent>
					</Card>
				</AnnotatedSection>
			) : null}
		</AnnotatedLayout>
	)
}
