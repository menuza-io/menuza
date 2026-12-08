import { Trans } from '@lingui/macro'
import { AuditAction, auditService } from '@repo/audit'
import { requireUserId, userHasOrganizationPermission } from '@repo/auth'
import {
	buildComparisonTable,
	isModuleKey,
	isPlanSlug,
	planSlugForName,
} from '@repo/common/modules'
import { db, eq, Organization } from '@repo/database'
import { AnnotatedLayout, AnnotatedSection } from '@repo/ui/annotated-layout'
import { Card, CardContent } from '@repo/ui/card'
import {
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
	useLoaderData,
} from 'react-router'

import { ChangeRequestCard } from '#app/components/billing/change-request-card.tsx'
import {
	PastDueCard,
	type PastDueView,
} from '#app/components/billing/past-due-card.tsx'
import { PlanComparisonTable } from '#app/components/modules/plan-comparison-table.tsx'
import { BillingCard } from '#app/components/settings/cards/organization/billing-card.tsx'
import { InvoicesCard } from '#app/components/settings/cards/organization/invoices-card.tsx'

import { loadOpenChangeRequest } from '#app/utils/billing/cancel-request.server.ts'
import { isPastDueStatus } from '#app/utils/billing/past-due.ts'
import { getLaunchStatus } from '#app/utils/env.server.ts'
import { loadPlanModuleSets } from '#app/utils/modules/plans.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	requireUserWithOrganizationPermission,
	ORG_PERMISSIONS,
} from '#app/utils/organization/permissions.server.ts'
import {
	checkoutAction,
	customerPortalAction,
	getPlansAndPrices,
	getOrganizationInvoices,
	hasLiveSubscription,
	loadBillingIssue,
	retryBillingPayment,
} from '#app/utils/payments.server.ts'

export async function loader({ request, params }: LoaderFunctionArgs) {
	const userId = await requireUserId(request)

	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		name: true,
		slug: true,
		size: true,
		stripeCustomerId: true,
		stripeSubscriptionId: true,
		stripeProductId: true,
		planName: true,
		subscriptionStatus: true,
	})

	// Block access to billing page for PUBLIC_BETA and CLOSED_BETA
	// EXCEPT for organizations with existing active subscriptions (grandfathered)
	const launchStatus = getLaunchStatus()
	// Past due or paused still counts: the organization must be able to pay.
	const hasActiveSubscription = hasLiveSubscription(organization)

	if (
		!hasActiveSubscription &&
		(launchStatus === 'PUBLIC_BETA' || launchStatus === 'CLOSED_BETA')
	) {
		throw new Response('Not Found', { status: 404 })
	}

	// Fetch plans (will be null if in beta and no active subscription)
	const shouldFetchPlans = launchStatus === 'LAUNCHED' || hasActiveSubscription
	let plansAndPrices: Awaited<ReturnType<typeof getPlansAndPrices>> | null =
		null
	let plansUnavailable = false
	if (shouldFetchPlans) {
		try {
			plansAndPrices = await getPlansAndPrices()
		} catch (error) {
			console.error('Failed to load billing plans:', error)
			plansUnavailable = true
		}
	}

	// What each plan includes (#127): the same data the Apps page and the
	// upgrade sheet use. Only when the plans loaded, so no half table shows.
	const planSets = plansAndPrices ? await loadPlanModuleSets() : null
	const url = new URL(request.url)
	const planParam = url.searchParams.get('plan')
	const moduleParam = url.searchParams.get('module')
	const moduleBilling = planSets
		? {
				comparison: buildComparisonTable(planSets),
				planModules: Object.fromEntries(
					planSets.map((plan) => [plan.slug, plan.modules]),
				),
				selectedPlan: isPlanSlug(planParam) ? planParam : null,
				selectedModule: isModuleKey(moduleParam) ? moduleParam : null,
			}
		: null

	let invoices: Awaited<ReturnType<typeof getOrganizationInvoices>> = []
	let invoicesUnavailable = false
	try {
		invoices = await getOrganizationInvoices(organization)
	} catch (error) {
		console.error('Failed to load invoices:', error)
		invoicesUnavailable = true
	}

	// Get current subscription price ID for accurate plan detection
	let currentPriceId: string | null = null
	if (organization.stripeSubscriptionId) {
		try {
			const { stripe } = await import('#app/utils/payments.server.ts')
			const subscription = await stripe.subscriptions.retrieve(
				organization.stripeSubscriptionId,
			)
			currentPriceId = subscription.items.data[0]?.price.id || null
		} catch (error) {
			console.error('Error fetching current subscription:', error)
		}
	}

	// Past due (#237): the open invoice and each failed attempt, read live from
	// the provider. Shown to the people who can retry (the page's actions need
	// the same `update:settings:any`).
	const canManageBilling = await userHasOrganizationPermission(
		userId,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	let pastDue: PastDueView | null = null
	if (isPastDueStatus(organization.subscriptionStatus) && canManageBilling) {
		pastDue = {
			since: null,
			daysOverdue: null,
			issue: await loadBillingIssue(organization),
		}
	}

	// Cancel or downgrade (#379): a request that takes effect at period end, for
	// the people who can change the subscription and while there is one to change.
	const changeRequest =
		canManageBilling && hasActiveSubscription
			? { open: await loadOpenChangeRequest(organization.id) }
			: null

	return {
		organization,
		pastDue,
		changeRequest,
		plansAndPrices,
		plansUnavailable,
		invoices,
		invoicesUnavailable,
		currentPriceId,
		moduleBilling,
		currentSlug: planSlugForName(organization.planName),
	}
}

export async function action({ request, params }: ActionFunctionArgs) {
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		name: true,
		slug: true,
		stripeSubscriptionId: true,
		subscriptionStatus: true,
	})

	// Block access to billing actions for PUBLIC_BETA and CLOSED_BETA
	// EXCEPT for organizations with existing active subscriptions (grandfathered)
	const launchStatus = getLaunchStatus()
	// Past due or paused still counts: the organization must be able to pay.
	const hasActiveSubscription = hasLiveSubscription(organization)

	if (
		!hasActiveSubscription &&
		(launchStatus === 'PUBLIC_BETA' || launchStatus === 'CLOSED_BETA')
	) {
		throw new Response('Not Found', { status: 404 })
	}

	// Changing the plan or opening the billing portal is an admin operation.
	const actorId = await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)

	const formData = await request.formData()
	const intent = formData.get('intent')
	const priceId = formData.get('priceId') as string | null

	// Fetch full organization data with billing fields for payment actions
	const [organizationWithBilling] = await db
		.select()
		.from(Organization)
		.where(eq(Organization.id, organization.id))
		.limit(1)

	if (!organizationWithBilling) {
		return Response.json({ error: 'Organization not found' }, { status: 404 })
	}

	if (intent === 'upgrade') {
		return checkoutAction(
			request,
			organizationWithBilling,
			priceId ?? undefined,
		)
	}

	if (intent === 'customer-portal') {
		return customerPortalAction(request, organizationWithBilling)
	}

	// Retry the failed subscription payment (#237): pays the open invoice only,
	// once a minute, and never changes the plan.
	if (intent === 'retry-payment') {
		const result = await retryBillingPayment(organizationWithBilling)
		await auditService.log({
			action: AuditAction.ORG_SETTINGS_UPDATED,
			userId: actorId,
			organizationId: organization.id,
			resourceType: 'organization',
			resourceId: organization.id,
			details: 'Billing payment retried',
			// The outcome only: never a card, an invoice id or an amount.
			metadata: { outcome: result.status },
			request,
		})
		return Response.json({
			retry:
				result.status === 'rate_limited'
					? { status: result.status, retryAt: result.retryAt.toISOString() }
					: result,
		})
	}

	return Response.json({ error: `Invalid intent: ${intent}` }, { status: 400 })
}

export default function BillingSettings() {
	const {
		organization,
		pastDue,
		changeRequest,
		plansAndPrices,
		plansUnavailable,
		invoices,
		invoicesUnavailable,
		currentPriceId,
		moduleBilling,
		currentSlug,
	} = useLoaderData<typeof loader>()

	return (
		<AnnotatedLayout>
			{pastDue ? (
				<AnnotatedSection>
					<PastDueCard view={pastDue} retry={null} />
				</AnnotatedSection>
			) : null}
			<AnnotatedSection>
				<BillingCard
					organization={organization}
					plansAndPrices={plansAndPrices}
					plansUnavailable={plansUnavailable}
					currentPriceId={currentPriceId}
					planModules={moduleBilling?.planModules ?? null}
					selectedPlan={moduleBilling?.selectedPlan ?? null}
				/>
			</AnnotatedSection>

			{moduleBilling ? (
				<AnnotatedSection
					id="billing-modules"
					title={<Trans>Compare plans</Trans>}
					description={<Trans>Every module against every plan.</Trans>}
				>
					<Card>
						<CardContent className="p-0">
							<PlanComparisonTable
								table={moduleBilling.comparison}
								currentSlug={currentSlug}
							/>
						</CardContent>
					</Card>
				</AnnotatedSection>
			) : null}

			{changeRequest ? (
				<AnnotatedSection>
					<ChangeRequestCard
						orgSlug={organization.slug}
						open={changeRequest.open}
					/>
				</AnnotatedSection>
			) : null}

			<AnnotatedSection>
				<InvoicesCard
					invoices={invoices}
					invoicesUnavailable={invoicesUnavailable}
				/>
			</AnnotatedSection>
		</AnnotatedLayout>
	)
}
