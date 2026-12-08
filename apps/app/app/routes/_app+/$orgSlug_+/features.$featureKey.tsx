import { Trans } from '@lingui/macro'
import { requireUserId, userHasOrganizationPermission } from '@repo/auth'
import { type PlanSlug } from '@repo/common/modules'
import { effectivePlanFor } from '@repo/common/modules-server'
import { db, eq, Organization } from '@repo/database'
import { Badge } from '@repo/ui/badge'
import { Button, buttonVariants } from '@repo/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/card'
import {
	data,
	Form,
	Link,
	useLoaderData,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
} from 'react-router'
import { ModulePreview } from '#app/components/modules/module-preview.tsx'
import {
	loadFeaturePage,
	requestFeature,
	withdrawFeatureRequest,
} from '#app/utils/features/requests.server.ts'
import { loadPlanModuleSets } from '#app/utils/modules/plans.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import { ORG_PERMISSIONS } from '#app/utils/organization/permissions.server.ts'

/**
 * `/:orgSlug/features/:featureKey` (#323): a short page for a feature that
 * exists but is not open for this restaurant yet: what it is, why it is not
 * available, and "Tell me when it's ready" (or Upgrade when the plan is the
 * reason). Only features Menuza announced have a page; any other key is a 404,
 * so unannounced work stays invisible. Asking grants nothing.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
		dataRegion: true,
	})
	const plans = await loadPlanModuleSets()
	const [org] = await db
		.select({
			planName: Organization.planName,
			planModules: Organization.planModules,
			subscriptionStatus: Organization.subscriptionStatus,
			stripeSubscriptionId: Organization.stripeSubscriptionId,
			createdAt: Organization.createdAt,
		})
		.from(Organization)
		.where(eq(Organization.id, organization.id))
		.limit(1)
	const currentSlug: PlanSlug | null = org
		? effectivePlanFor(org).planSlug
		: null
	const canManageBilling = await userHasOrganizationPermission(
		userId,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	const view = await loadFeaturePage({
		organization,
		featureKey: params.featureKey ?? '',
		plans,
		currentSlug,
		viewerId: userId,
		viewerCanManage: canManageBilling,
	})
	if (!view) throw new Response('Not Found', { status: 404 })
	return { orgSlug: organization.slug, view, canManageBilling }
}

export async function action({ request, params }: ActionFunctionArgs) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		dataRegion: true,
	})
	const form = await request.formData()
	const intent = form.get('intent')
	const featureKey = params.featureKey ?? ''
	if (intent === 'request') {
		const result = await requestFeature({ organization, featureKey, userId })
		if (!result.ok) throw new Response('Not Found', { status: 404 })
		return { ok: true, requested: true }
	}
	if (intent === 'withdraw') {
		const canManage = await userHasOrganizationPermission(
			userId,
			organization.id,
			ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
		)
		const result = await withdrawFeatureRequest({
			organizationId: organization.id,
			featureKey,
			userId,
			canManage,
		})
		if (!result.ok) return data({ error: result.refusal }, { status: 403 })
		return { ok: true, requested: false }
	}
	return data({ error: 'invalid_intent' }, { status: 400 })
}

export default function FeatureRequestPage() {
	const { orgSlug, view, canManageBilling } = useLoaderData<typeof loader>()
	const planReason = view.reason === 'plan'
	const upgradeName = view.upgradePlan?.name ?? ''
	return (
		<div
			className="mx-auto flex max-w-xl flex-col gap-6"
			data-feature={view.key}
		>
			<Card>
				<CardHeader>
					<CardTitle className="flex flex-wrap items-center gap-2">
						{view.title}
						<Badge variant="outline">
							{view.reason === 'region' ? (
								<Trans>Not in your region yet</Trans>
							) : planReason ? (
								<Trans>Not on your plan</Trans>
							) : (
								<Trans>Coming soon</Trans>
							)}
						</Badge>
					</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-4">
					<p className="text-sm text-pretty">{view.description}</p>
					<p className="text-muted-foreground text-sm" data-testid="why">
						{view.reason === 'region' ? (
							<Trans>
								This is not available in your data region yet. Tell us you want
								it and we will email you when it opens.
							</Trans>
						) : planReason ? (
							<Trans>This is not included in your plan.</Trans>
						) : (
							<Trans>
								This is still rolling out. Tell us you want it and we will email
								you when it is ready for your restaurant.
							</Trans>
						)}
					</p>
					{view.previewKind ? (
						<ModulePreview orgSlug={orgSlug} module={view.previewKind} />
					) : null}
					{planReason && view.upgradePlan ? (
						canManageBilling ? (
							<Link
								to={`/${orgSlug}/settings/billing?plan=${view.upgradePlan.slug}${view.moduleKey ? `&module=${view.moduleKey}` : ''}`}
								className={buttonVariants()}
								data-testid="upgrade-button"
							>
								<Trans>Upgrade to {upgradeName}</Trans>
							</Link>
						) : (
							<p
								className="text-muted-foreground text-sm"
								data-testid="ask-an-owner"
							>
								<Trans>Ask an owner to upgrade.</Trans>
							</p>
						)
					) : view.requested ? (
						<Form method="post" className="flex flex-wrap items-center gap-3">
							<input type="hidden" name="intent" value="withdraw" />
							<p className="text-sm" data-testid="requested">
								<Trans>
									Thanks. We will email you when it is ready. Asking does not
									turn it on.
								</Trans>
							</p>
							{view.canWithdraw ? (
								<Button type="submit" variant="outline" size="sm">
									<Trans>Withdraw my request</Trans>
								</Button>
							) : null}
						</Form>
					) : (
						<Form method="post">
							<input type="hidden" name="intent" value="request" />
							<Button type="submit" data-testid="tell-me">
								<Trans>Tell me when it's ready</Trans>
							</Button>
						</Form>
					)}
				</CardContent>
			</Card>
		</div>
	)
}
