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
import { smsUsageByLocation } from '@repo/marketing/server/sms-allowance'
import { lastCompleteMonthKey } from '@repo/reports'
import { AnnotatedLayout, AnnotatedSection } from '@repo/ui/annotated-layout'
import { Card, CardContent } from '@repo/ui/card'
import {
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
	useLoaderData,
} from 'react-router'

import {
	BillingLocationsCard,
	type BillingLocationsView,
} from '#app/components/billing/billing-locations-card.tsx'
import { ChangeRequestCard } from '#app/components/billing/change-request-card.tsx'
import {
	PastDueCard,
	type PastDueView,
} from '#app/components/billing/past-due-card.tsx'
import { PlanComparisonTable } from '#app/components/modules/plan-comparison-table.tsx'
import { BillingCard } from '#app/components/settings/cards/organization/billing-card.tsx'
import { InvoicesCard } from '#app/components/settings/cards/organization/invoices-card.tsx'
import {
	KeptByDirectCard,
	type KeptByDirectView,
} from '#app/components/settings/cards/organization/kept-by-direct-card.tsx'
import { MarketingTextsCard } from '#app/components/settings/cards/organization/marketing-texts-card.tsx'
import {
	PhoneUsageCard,
	type PhoneUsageCardView,
} from '#app/components/settings/cards/organization/phone-usage-card.tsx'

import { loadOpenChangeRequest } from '#app/utils/billing/cancel-request.server.ts'
import { loadBillingLocations } from '#app/utils/billing/location-billing.server.ts'
import { daysOverdue, isPastDueStatus } from '#app/utils/billing/past-due.ts'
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
import { hasPhoneAgentRow } from '#app/utils/phone-agent/phone-agent.server.ts'
import { loadUsageView } from '#app/utils/phone-agent/usage.server.ts'
import { defaultReportingTimeZone } from '#app/utils/reports/schedules.server.ts'
import { resolveReportTokenGrants } from '#app/utils/reports/token-grants.server.ts'
import { resolveRegionalTenantApiUrls } from '#app/utils/tenant-api.server.ts'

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
		pastDueSince: true,
		dataRegion: true,
		hasProvisionedDb: true,
		deliveryCommissionBp: true,
		billingModel: true,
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

	// Marketing text sends used this month, per location (#247). Numbers only.
	const { allowance, locations } = await smsUsageByLocation(organization.id)
	const smsUsage = {
		periodKey: allowance.periodKey,
		limit: allowance.limit,
		extra: allowance.extra,
		used: allowance.used,
		remaining: allowance.remaining,
		resetsAt: allowance.resetsAt,
		locations,
	}

	// What ordering direct kept last month (#221), next to the plan price: only
	// for members whose reports token covers sales, read from the region by the
	// browser. An estimate; the rate is the organization's own.
	let keptByDirect: KeptByDirectView | null = null
	if (organization.hasProvisionedDb) {
		const grants = await resolveReportTokenGrants({
			request,
			userId,
			organizationId: organization.id,
		})
		if (grants.subjects.includes('sales')) {
			keptByDirect = {
				orgSlug: organization.slug,
				month: lastCompleteMonthKey(new Date()),
				timeZone: await defaultReportingTimeZone(organization.id),
				tokenUrl: `/${organization.slug}/reports/token`,
				tenantApiUrl: resolveRegionalTenantApiUrls(organization.dataRegion)
					.tenantApiUrl,
				commissionBp: organization.deliveryCommissionBp,
			}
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
			since: organization.pastDueSince?.toISOString() ?? null,
			daysOverdue: daysOverdue(organization.pastDueSince),
			issue: await loadBillingIssue(organization),
		}
	}

	// Cancel or downgrade (#379): a request that takes effect at period end, for
	// the people who can change the subscription and while there is one to change.
	const changeRequest =
		canManageBilling && hasActiveSubscription
			? { open: await loadOpenChangeRequest(organization.id) }
			: null

	// Phone agent minutes this month and the estimated extra cost (#308), for the
	// people who manage billing, when there is an agent to bill. Numbers only.
	let phoneUsage: PhoneUsageCardView | null = null
	if (
		canManageBilling &&
		organization.dataRegion === 'us' &&
		(await hasPhoneAgentRow(organization.id))
	) {
		const { summary } = await loadUsageView(organization.id)
		phoneUsage = {
			orgSlug: organization.slug,
			periodKey: summary.periodKey,
			minutesUsed: summary.minutesUsed,
			minutesIncluded: summary.minutesIncluded,
			minutesExtra: summary.minutesExtra,
			estimatedCostMinor: summary.estimatedCostMinor,
			final: summary.final,
		}
	}

	// Per-location billing (#128): each location with its state and amount. Only
	// for a subscription priced per location; a seat subscription shows no list.
	let billingLocations: BillingLocationsView | null = null
	if (organization.billingModel === 'location') {
		const { locations, billed } = await loadBillingLocations(organization.id)
		const prices = plansAndPrices
			? [
					plansAndPrices.prices.base?.monthly,
					plansAndPrices.prices.base?.yearly,
					plansAndPrices.prices.plus?.monthly,
					plansAndPrices.prices.plus?.yearly,
				]
			: []
		const current = prices.find((price) => price?.id === currentPriceId)
		// A flat per-location price only: a tiered price has no single amount. A
		// yearly price is shown per month.
		const flat = current && current.unitAmount ? current : null
		billingLocations = {
			orgSlug: organization.slug,
			locations,
			billed,
			unitAmountMinor: flat
				? Math.round(
						flat.interval === 'year' ? flat.unitAmount! / 12 : flat.unitAmount!,
					)
				: null,
			currency: flat?.currency ?? null,
		}
	}

	return {
		organization,
		billingLocations,
		pastDue,
		changeRequest,
		phoneUsage,
		plansAndPrices,
		plansUnavailable,
		invoices,
		invoicesUnavailable,
		currentPriceId,
		smsUsage,
		keptByDirect,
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
		billingLocations,
		pastDue,
		changeRequest,
		plansAndPrices,
		plansUnavailable,
		invoices,
		invoicesUnavailable,
		currentPriceId,
		smsUsage,
		keptByDirect,
		phoneUsage,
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

			{billingLocations ? (
				<AnnotatedSection>
					<BillingLocationsCard view={billingLocations} />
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

			{keptByDirect ? (
				<AnnotatedSection>
					<KeptByDirectCard view={keptByDirect} />
				</AnnotatedSection>
			) : null}

			<AnnotatedSection>
				<MarketingTextsCard usage={smsUsage} />
			</AnnotatedSection>

			{phoneUsage ? (
				<AnnotatedSection>
					<PhoneUsageCard view={phoneUsage} />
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
