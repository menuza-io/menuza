import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { AnnotatedLayout, AnnotatedSection } from '@repo/ui/annotated-layout'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@repo/ui/card'
import {
	type LoaderFunctionArgs,
	Link,
	useLoaderData,
	useRevalidator,
} from 'react-router'
import { GeneralErrorBoundary } from '#app/components/error-boundary.tsx'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	ORG_PERMISSIONS,
	requireUserWithOrganizationPermission,
} from '#app/utils/organization/permissions.server.ts'
import { getPayoutsView } from '#app/utils/payments/payouts.server.ts'
import {
	checkRateLimit,
	PAYOUTS_VIEW_RATE_LIMIT,
} from '#app/utils/rate-limit.server.ts'

export async function loader({ request, params }: LoaderFunctionArgs) {
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
		dataRegion: true,
		shopPaymentProvider: true,
		stripeConnectAccountId: true,
	})
	const userId = await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	const limit = await checkRateLimit(
		{ type: 'token', value: `${organization.id}:${userId}` },
		PAYOUTS_VIEW_RATE_LIMIT,
	)
	if (!limit.allowed) {
		return { slug: organization.slug, view: { state: 'rate-limited' } as const }
	}
	return {
		slug: organization.slug,
		view: await getPayoutsView(organization, request),
	}
}

function formatMoney(cents: number, currency: string, locale: string) {
	const code = currency.toUpperCase()
	try {
		const format = new Intl.NumberFormat(locale, {
			style: 'currency',
			currency: code,
		})
		// Zero-decimal (JPY) and three-decimal (KWD) currencies differ from 100.
		const digits = format.resolvedOptions().maximumFractionDigits ?? 2
		return format.format(cents / 10 ** digits)
	} catch {
		return `${cents / 100} ${code}`
	}
}

// UTC keeps server and browser output identical (no hydration mismatch).
function formatDate(iso: string, locale: string) {
	return new Date(iso).toLocaleDateString(locale, { timeZone: 'UTC' })
}

export default function PayoutsRoute() {
	const { slug, view } = useLoaderData<typeof loader>()
	const { _, i18n } = useLingui()
	const revalidator = useRevalidator()
	const failed = view.state === 'unavailable' || view.state === 'rate-limited'

	return (
		<AnnotatedLayout>
			<AnnotatedSection>
				<div className="flex flex-col gap-6" data-testid="payouts-page">
					<div>
						<h1 className="text-2xl font-semibold">
							<Trans>Balance and payouts</Trans>
						</h1>
						<p className="text-muted-foreground text-sm">
							<Trans>
								Read-only view of your shop balance and bank deposits.
							</Trans>
						</p>
					</div>
					{view.state === 'ready' ? (
						<PayoutsReady
							snapshot={view.snapshot}
							locale={i18n.locale}
							labels={{
								available: _(msg`Available`),
								inTransit: _(msg`On its way to the bank`),
								pending: _(msg`Pending`),
								reserved: _(msg`Held in reserve`),
							}}
						/>
					) : (
						<Card>
							<CardContent className="flex flex-col items-start gap-3 pt-6">
								<p role={failed ? 'alert' : undefined} className="text-sm">
									{view.state === 'unsupported' ? (
										<Trans>
											Balance and payouts are only available for shops in the US
											that take payments through Stripe. This shop is in another
											region or uses another payment processor.
										</Trans>
									) : view.state === 'not-connected' ? (
										<Trans>
											Connect a payout account before payouts can be shown.
										</Trans>
									) : view.state === 'rate-limited' ? (
										<Trans>
											Too many refreshes. Wait a minute, then try again.
										</Trans>
									) : (
										<Trans>
											Payouts could not be loaded right now. Try again in a
											minute.
										</Trans>
									)}
								</p>
								{failed ? (
									<Button
										variant="outline"
										onClick={() => revalidator.revalidate()}
										disabled={revalidator.state !== 'idle'}
									>
										<Trans>Try again</Trans>
									</Button>
								) : null}
								<Button
									variant="outline"
									render={<Link to={`/${slug}/settings/shop`} />}
								>
									<Trans>Open shop settings</Trans>
								</Button>
							</CardContent>
						</Card>
					)}
				</div>
			</AnnotatedSection>
		</AnnotatedLayout>
	)
}

type ReadyView = Extract<
	Awaited<ReturnType<typeof getPayoutsView>>,
	{ state: 'ready' }
>

function PayoutsReady({
	snapshot,
	locale,
	labels,
}: {
	snapshot: ReadyView['snapshot']
	locale: string
	labels: Record<'available' | 'inTransit' | 'pending' | 'reserved', string>
}) {
	const { balance, payouts } = snapshot
	const cards = [
		['available', labels.available, balance.availableCents],
		['in-transit', labels.inTransit, balance.inTransitCents],
		['pending', labels.pending, balance.pendingCents],
		['reserved', labels.reserved, balance.reservedCents],
	] as const
	return (
		<>
			<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
				{cards.map(([key, label, cents]) => (
					<Card key={key} data-testid={`balance-${key}`}>
						<CardContent className="pt-6">
							<dl>
								<dt className="text-muted-foreground text-sm">{label}</dt>
								<dd className="text-xl font-semibold tabular-nums">
									<bdi>{formatMoney(cents, balance.currency, locale)}</bdi>
								</dd>
							</dl>
						</CardContent>
					</Card>
				))}
			</div>
			<Card>
				<CardHeader>
					<CardTitle id="payouts-heading">
						<Trans>Payouts</Trans>
					</CardTitle>
					{payouts.length >= 30 ? (
						<CardDescription>
							<Trans>
								Showing the latest 30 payouts. The on-its-way figure counts only
								these.
							</Trans>
						</CardDescription>
					) : null}
				</CardHeader>
				<CardContent>
					{payouts.length === 0 ? (
						<p className="text-muted-foreground text-sm">
							<Trans>No payouts yet.</Trans>
						</p>
					) : (
						<div
							className="overflow-x-auto"
							role="region"
							aria-labelledby="payouts-heading"
							tabIndex={0}
						>
							<table className="w-full text-sm">
								<caption className="sr-only">
									<Trans>Recent payouts</Trans>
								</caption>
								<thead>
									<tr className="text-muted-foreground border-b">
										<th
											scope="col"
											className="py-2 pe-4 text-start font-medium"
										>
											<Trans>Date</Trans>
										</th>
										<th
											scope="col"
											className="py-2 pe-4 text-start font-medium"
										>
											<Trans>Arrival date</Trans>
										</th>
										<th
											scope="col"
											className="py-2 pe-4 text-start font-medium"
										>
											<Trans>Status</Trans>
										</th>
										<th scope="col" className="py-2 text-end font-medium">
											<Trans>Amount</Trans>
										</th>
									</tr>
								</thead>
								<tbody className="divide-y">
									{payouts.map((payout) => (
										<tr key={payout.id} data-testid={`payout-row-${payout.id}`}>
											<td className="py-2.5 pe-4">
												{formatDate(payout.createdAt, locale)}
											</td>
											<td className="py-2.5 pe-4">
												{formatDate(payout.arrivalDate, locale)}
											</td>
											<td className="py-2.5 pe-4">
												<Badge
													variant={
														payout.status === 'paid'
															? 'default'
															: payout.status === 'failed'
																? 'destructive'
																: 'secondary'
													}
												>
													{payout.status === 'paid' ? (
														<Trans>Paid</Trans>
													) : payout.status === 'in_transit' ? (
														<Trans>In transit</Trans>
													) : payout.status === 'failed' ? (
														<Trans>Failed</Trans>
													) : payout.status === 'canceled' ? (
														<Trans>Canceled</Trans>
													) : (
														<Trans>Pending</Trans>
													)}
												</Badge>
											</td>
											<td className="py-2.5 text-end font-medium tabular-nums">
												<bdi>
													{formatMoney(
														payout.amountCents,
														payout.currency,
														locale,
													)}
												</bdi>
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</CardContent>
			</Card>
		</>
	)
}

export function ErrorBoundary() {
	return <GeneralErrorBoundary />
}
