import { Trans, Plural } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { type ModuleKey, type PlanSlug } from '@repo/common/modules'
import { brand } from '@repo/config/brand'
import { type Organization } from '@repo/database/types'

import { Badge } from '@repo/ui/badge'
import { Button, buttonVariants } from '@repo/ui/button'
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@repo/ui/card'
import { Icon } from '@repo/ui/icon'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemTitle,
} from '@repo/ui/item'
import { useState, useEffect } from 'react'
import { Form } from 'react-router'
import { MODULE_COPY } from '#app/utils/modules/module-copy.ts'
import { type getPlansAndPrices } from '#app/utils/payments.server.ts'

// App has no /pricing, /contact or /support routes: an unknown first path
// segment is read as an organization slug and 404s. Plans are listed further
// down this card, and sales and billing questions go to the support inbox.
const PLANS_ANCHOR_ID = 'billing-plans'

// The subjects stay in English on purpose: they are for the support team,
// which reads English and sorts its inbox by them, not for the operator.
function mailtoHref(subject: string) {
	return `mailto:${brand.supportEmail}?subject=${encodeURIComponent(subject)}`
}
const ENTERPRISE_CONTACT_HREF = mailtoHref('Enterprise plan')
const BILLING_CONTACT_HREF = mailtoHref('Billing question')

// Following an in-page link scrolls but does not move focus, so keyboard and
// screen-reader users would stay on Subscribe. Focus the plans as well.
function focusPlans() {
	document.getElementById(PLANS_ANCHOR_ID)?.focus({ preventScroll: true })
}

const PLANS = {
	Base: {
		name: 'Base plan',
		seats: 3,
		price: 7.99,
		additionalSeatPrice: 4.99,
	},
	Plus: {
		name: 'Plus plan',
		seats: 5,
		price: 49.99,
		additionalSeatPrice: 9.99,
	},
}

type BillingCardProps = {
	organization: Pick<
		Organization,
		| 'id'
		| 'name'
		| 'slug'
		| 'stripeCustomerId'
		| 'stripeSubscriptionId'
		| 'stripeProductId'
		| 'planName'
		| 'subscriptionStatus'
	> & {
		_count?: {
			users: number
		}
	}
	plansAndPrices?: Awaited<ReturnType<typeof getPlansAndPrices>> | null
	plansUnavailable?: boolean
	isClosedBeta?: boolean
	/** The modules each plan includes (#127), from the same data as the table. */
	planModules?: Partial<Record<PlanSlug, readonly ModuleKey[]>> | null
	/** A plan chosen by an Upgrade button elsewhere (`?plan=`): highlighted. */
	selectedPlan?: PlanSlug | null
}

export function BillingCard({
	organization,
	plansAndPrices,
	plansUnavailable,
	isClosedBeta,
	currentPriceId,
	planModules,
	selectedPlan,
}: BillingCardProps & { currentPriceId?: string | null }) {
	const [billingInterval, setBillingInterval] = useState<'monthly' | 'yearly'>(
		'monthly',
	)

	// Update billing interval when data becomes available
	useEffect(() => {
		if (currentPriceId && plansAndPrices) {
			const isYearly =
				currentPriceId === plansAndPrices.prices.base?.yearly?.id ||
				currentPriceId === plansAndPrices.prices.plus?.yearly?.id

			setBillingInterval(isYearly ? 'yearly' : 'monthly')
		}
	}, [currentPriceId, plansAndPrices])

	if (isClosedBeta) {
		return (
			<Card>
				<CardHeader>
					<CardTitle>
						<Trans>Billing & Subscription</Trans>
					</CardTitle>
					<CardDescription>
						<Trans>Manage your organization's subscription</Trans>
					</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="py-8 text-center">
						<div className="mb-4">
							<Badge variant="secondary" className="text-sm">
								<Trans>Beta Access</Trans>
							</Badge>
						</div>
						<p className="text-muted-foreground">
							<Trans>
								You are covered during our beta phase. No billing required at
								this time.
							</Trans>
						</p>
					</div>
				</CardContent>
			</Card>
		)
	}

	return (
		<div className="space-y-6">
			{plansUnavailable ? (
				<div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900 dark:text-amber-200">
					<Trans>
						We could not load plan pricing right now. You can still manage an
						existing subscription from the customer portal.
					</Trans>
				</div>
			) : null}
			{/* Current Subscription Status */}
			<Card>
				<CardHeader>
					<CardTitle>
						<Trans>Current Subscription</Trans>
					</CardTitle>
					<CardDescription>
						<Trans>Your organization's current plan and billing status</Trans>
					</CardDescription>
				</CardHeader>
				<CardContent className="p-0">
					<Item>
						<ItemContent>
							<ItemTitle className="flex flex-wrap items-center gap-2 text-lg font-medium">
								{organization.planName || 'Free Plan'}
								{organization.subscriptionStatus && (
									<Badge
										variant={
											organization.subscriptionStatus === 'active'
												? 'default'
												: organization.subscriptionStatus === 'trialing'
													? 'secondary'
													: 'destructive'
										}
									>
										{organization.subscriptionStatus === 'active'
											? 'Active'
											: organization.subscriptionStatus === 'trialing'
												? 'Trial'
												: organization.subscriptionStatus}
									</Badge>
								)}
							</ItemTitle>
							<ItemDescription>
								{organization.subscriptionStatus === 'active' ? (
									<Trans>Billed monthly</Trans>
								) : organization.subscriptionStatus === 'trialing' ? (
									<Trans>Trial period active</Trans>
								) : organization.stripeCustomerId ? (
									<Trans>Subscription inactive</Trans>
								) : (
									<Trans>No active subscription</Trans>
								)}
							</ItemDescription>
							{organization._count?.users && (
								<ItemDescription className="text-sm">
									<Plural
										value={organization._count.users}
										one="# active member"
										other="# active members"
									/>
								</ItemDescription>
							)}
						</ItemContent>
						<ItemActions className="flex flex-wrap justify-end gap-2">
							{organization.stripeCustomerId ? (
								<Form method="post">
									<input type="hidden" name="intent" value="customer-portal" />
									<Button type="submit" variant="outline">
										<Trans>Manage Subscription</Trans>
									</Button>
								</Form>
							) : (
								<a
									href={`#${PLANS_ANCHOR_ID}`}
									onClick={focusPlans}
									className={buttonVariants()}
								>
									<Trans>Subscribe</Trans>
								</a>
							)}
						</ItemActions>
					</Item>
				</CardContent>
			</Card>

			{/* Billing Interval Toggle */}
			{plansAndPrices && (
				<div className="flex items-center justify-end">
					<div className="bg-muted flex items-center space-x-2 rounded-lg p-1">
						<button
							type="button"
							onClick={() => setBillingInterval('monthly')}
							className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
								billingInterval === 'monthly'
									? 'bg-background text-foreground shadow-sm'
									: 'text-muted-foreground hover:text-foreground'
							}`}
						>
							<Trans>Monthly</Trans>
						</button>
						<button
							type="button"
							onClick={() => setBillingInterval('yearly')}
							className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${
								billingInterval === 'yearly'
									? 'bg-background text-foreground shadow-sm'
									: 'text-muted-foreground hover:text-foreground'
							}`}
						>
							<Trans>Yearly</Trans>
							<Badge variant="default" className="ml-2 text-xs">
								<Trans>Save 20%</Trans>
							</Badge>
						</button>
					</div>
				</div>
			)}

			{/* Available Plans */}
			{plansAndPrices ? (
				<div
					id={PLANS_ANCHOR_ID}
					tabIndex={-1}
					className="grid scroll-mt-4 gap-6 outline-none lg:grid-cols-2"
				>
					<PricingPlan
						title={PLANS.Base.name}
						stripePrice={plansAndPrices.prices.base?.[billingInterval]}
						includesSeats={PLANS.Base.seats}
						billingInterval={billingInterval}
						currentPlan={
							currentPriceId ===
							plansAndPrices?.prices.base?.[billingInterval]?.id
						}
						priceId={plansAndPrices?.prices.base?.[billingInterval]?.id}
						modules={planModules?.base}
						selected={selectedPlan === 'base'}
					/>
					<PricingPlan
						title={PLANS.Plus.name}
						stripePrice={plansAndPrices.prices.plus?.[billingInterval]}
						includesSeats={PLANS.Plus.seats}
						billingInterval={billingInterval}
						currentPlan={
							currentPriceId ===
							plansAndPrices?.prices.plus?.[billingInterval]?.id
						}
						priceId={plansAndPrices?.prices.plus?.[billingInterval]?.id}
						modules={planModules?.plus}
						selected={selectedPlan === 'plus'}
					/>
				</div>
			) : (
				<Card
					id={PLANS_ANCHOR_ID}
					tabIndex={-1}
					className="scroll-mt-4 outline-none"
				>
					<CardContent className="p-6">
						<div className="text-muted-foreground text-center">
							<p>
								<Trans>Unable to load pricing information</Trans>
							</p>
							<p className="text-sm">
								<Trans>
									Please check your Stripe configuration or try again later
								</Trans>
							</p>
						</div>
					</CardContent>
				</Card>
			)}

			{/* Enterprise Plan */}
			<Card>
				<CardContent className="p-0">
					<Item>
						<ItemContent>
							<ItemTitle className="text-base">
								<Trans>Enterprise Plan</Trans>
							</ItemTitle>
							<ItemDescription>
								<Trans>
									Single sign-on, custom SLA, private support channel, and more.
								</Trans>
							</ItemDescription>
						</ItemContent>
						<ItemActions>
							<a
								href={ENTERPRISE_CONTACT_HREF}
								className={buttonVariants({ variant: 'outline' })}
							>
								<Trans>Contact sales</Trans>
							</a>
						</ItemActions>
					</Item>
				</CardContent>
			</Card>

			{/* Help Section */}
			<Card>
				<CardContent className="p-0">
					<Item>
						<ItemContent>
							<ItemTitle className="text-muted-foreground text-sm font-medium">
								<Trans>Questions about billing?</Trans>
							</ItemTitle>
							{/* Visible too, for anyone without a mail app to open the link. */}
							<ItemDescription className="select-all">
								{brand.supportEmail}
							</ItemDescription>
						</ItemContent>
						<ItemActions>
							<a
								href={BILLING_CONTACT_HREF}
								className={buttonVariants({
									variant: 'link',
									className: 'text-sm',
								})}
							>
								<Trans>Get in touch</Trans>
							</a>
						</ItemActions>
					</Item>
				</CardContent>
			</Card>
		</div>
	)
}

function PricingPlan({
	title,
	stripePrice,
	includesSeats,
	billingInterval,
	currentPlan,
	priceId,
	modules,
	selected,
}: {
	modules?: readonly ModuleKey[]
	selected?: boolean
	title: string
	stripePrice?: {
		id: string
		productId: string
		unitAmount: number | null
		currency: string
		interval: string | null | undefined
		trialPeriodDays: number | null | undefined
		tiers?: Array<{
			flat_amount: number | null
			unit_amount: number | null
			up_to: number | null
		}>
	}
	includesSeats: number
	billingInterval: 'monthly' | 'yearly'
	currentPlan?: boolean
	priceId?: string
}) {
	if (!stripePrice) {
		return (
			<Card>
				<CardContent className="p-6">
					<div className="text-muted-foreground text-center">
						<p>
							<Trans>Pricing not available</Trans>
						</p>
						<p className="text-sm">
							<Trans>Please check your Stripe configuration</Trans>
						</p>
					</div>
				</CardContent>
			</Card>
		)
	}

	// Handle tiered pricing - get the base price from the first tier's flat_amount
	let basePrice = 0
	let additionalUserPrice = 0

	if (stripePrice.unitAmount) {
		// Standard pricing
		basePrice = stripePrice.unitAmount / 100
	} else if (
		(stripePrice as any).tiers &&
		(stripePrice as any).tiers.length > 0
	) {
		// Tiered pricing - use the first tier's flat_amount
		const firstTier = (stripePrice as any).tiers[0]
		const secondTier = (stripePrice as any).tiers[1]

		if (firstTier?.flat_amount) {
			basePrice = firstTier.flat_amount / 100
		}

		// Get additional user pricing from second tier
		if (secondTier?.unit_amount) {
			additionalUserPrice = secondTier.unit_amount / 100
		}
	}

	if (basePrice === 0) {
		return (
			<Card>
				<CardContent className="p-6">
					<div className="text-muted-foreground text-center">
						<p>
							<Trans>Price not configured</Trans>
						</p>
						<p className="text-sm">
							<Trans>Contact support for pricing</Trans>
						</p>
					</div>
				</CardContent>
			</Card>
		)
	}

	const displayPrice = billingInterval === 'yearly' ? basePrice / 12 : basePrice

	const basePriceValue = basePrice.toFixed(2)
	const includesSeatsValue = includesSeats
	const monthlyPrice =
		billingInterval === 'yearly'
			? (additionalUserPrice / 12).toFixed(2)
			: additionalUserPrice.toFixed(2)
	const annualPrice = additionalUserPrice.toFixed(2)

	return (
		<Card
			className={currentPlan || selected ? 'ring-primary ring-2' : ''}
			data-selected={selected ? 'true' : undefined}
		>
			<CardHeader>
				<div className="flex items-baseline gap-2">
					<CardTitle className="text-2xl font-bold">
						${displayPrice.toFixed(2)}
					</CardTitle>
					<span className="text-muted-foreground text-sm">
						<Trans>per month</Trans>
					</span>
				</div>
				{billingInterval === 'yearly' && (
					<div className="text-muted-foreground text-sm">
						<Trans>${basePriceValue} billed annually</Trans>
					</div>
				)}
				<CardDescription>{title}</CardDescription>
			</CardHeader>
			<CardContent>
				<ul className="text-muted-foreground mb-4 space-y-2 text-sm">
					<li>
						<Trans>Includes {includesSeatsValue} user seats</Trans>
					</li>
					{additionalUserPrice > 0 && (
						<li>
							<Trans>Additional users: ${monthlyPrice}/user/month</Trans>
							{billingInterval === 'yearly' && (
								<span className="block text-xs opacity-75">
									<Trans>(${annualPrice} billed annually per user)</Trans>
								</span>
							)}
						</li>
					)}
				</ul>
				<PlanModulesList modules={modules} />

				<Form method="post">
					<input type="hidden" name="intent" value="upgrade" />
					<input type="hidden" name="priceId" value={priceId} />
					<Button
						disabled={currentPlan}
						variant={currentPlan ? 'outline' : 'default'}
						type="submit"
						className="w-full"
					>
						{currentPlan ? (
							<>
								<Icon name="check" className="h-4 w-4" />{' '}
								<Trans>Current Plan</Trans>
							</>
						) : (
							<Trans>Upgrade</Trans>
						)}
					</Button>
				</Form>
			</CardContent>
		</Card>
	)
}

/** The modules a plan includes, named from the one registry (#127). */
function PlanModulesList({ modules }: { modules?: readonly ModuleKey[] }) {
	const { _ } = useLingui()
	if (!modules) return null
	return (
		<div className="mb-4 text-sm" data-testid="plan-modules">
			<p className="text-muted-foreground mb-1">
				<Trans>Modules included</Trans>
			</p>
			{modules.length === 0 ? (
				<p className="text-muted-foreground">
					<Trans>No extra modules</Trans>
				</p>
			) : (
				<ul className="flex flex-wrap gap-x-3 gap-y-1">
					{modules.map((key) => (
						<li key={key} className="flex items-center gap-1">
							<Icon name="check" className="h-3.5 w-3.5" />
							{_(MODULE_COPY[key].label)}
						</li>
					))}
				</ul>
			)}
		</div>
	)
}
