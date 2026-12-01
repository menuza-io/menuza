import { msg, Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { isImpersonating, userHasOrganizationPermission } from '@repo/auth'
import { getFeatureFlag } from '@repo/common/feature-flags'
import { formatMinor } from '@repo/common/money-format'
import { ORDER_PROBLEMS_FLAG } from '@repo/common/order-problems'
import { TEST_ORDER_FLAG, TEST_ORDER_BADGE } from '@repo/common/test-orders'
import { cn } from '@repo/ui'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { Icon } from '@repo/ui/icon'
import { PageTitle } from '@repo/ui/page-title'
import { useCallback, useEffect, useState } from 'react'
import {
	data,
	type LoaderFunctionArgs,
	Link,
	redirect,
	useLoaderData,
	useNavigate,
	useSearchParams,
} from 'react-router'
import { z } from 'zod'
import { DailyLimitsPanel } from '#app/components/orders/daily-limits-panel.tsx'
import { DeliveriesPanel } from '#app/components/orders/deliveries-panel.tsx'
import { NewOrderBanner } from '#app/components/orders/new-order-banner.tsx'
import { OrderHistoryTab } from '#app/components/orders/order-history-tab.tsx'
import {
	OrderStatusLabel,
	PaymentStatusLabel,
} from '#app/components/orders/order-status.tsx'
import { OrderingControls } from '#app/components/orders/ordering-controls.tsx'
import { OrdersBell } from '#app/components/orders/orders-bell.tsx'
import { PlaceTestOrderButton } from '#app/components/orders/place-test-order-button.tsx'
import { PrepScheduleBanner } from '#app/components/orders/prep-schedule-banner.tsx'
import { SlotLimitsPanel } from '#app/components/orders/slot-limits-panel.tsx'
import { WaitingLane } from '#app/components/orders/waiting-lane.tsx'
import { OpenTabs } from '#app/components/qr/open-tabs.tsx'
import { useNewOrderAlerts } from '#app/hooks/use-new-order-alerts.ts'
import { useOrdersClient } from '#app/hooks/use-orders-client.ts'
import { isCateringEnabled } from '#app/utils/catering/catering-context.server.ts'
import { useActiveLocation } from '#app/utils/location/locations.ts'
import { loadOrderingControls } from '#app/utils/location/ordering-controls.server.ts'
import { isLoyaltyFeatureEnabled } from '#app/utils/loyalty/access.server.ts'
import { requireMenuRead } from '#app/utils/menu/access.server.ts'
import { getOrderCustomerLinkAccess } from '#app/utils/orders/customer-link.server.ts'
import { loadDailyLimitLocations } from '#app/utils/orders/daily-dish-limits.server.ts'
import { loadDeliveryLocations } from '#app/utils/orders/deliveries.server.ts'
import {
	type Order,
	orderSchema,
	paymentDisplayStatus,
	WAITING_ORDER_STATUS,
	relativeTime,
} from '#app/utils/orders/order-model.ts'
import { ordersHref } from '#app/utils/orders/orders-link.ts'
import { loadSlotLimitLocations } from '#app/utils/orders/slot-limits.server.ts'
import {
	readSoundChoice,
	shouldPollOrders,
} from '#app/utils/orders/waiting-chime.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import { ORG_PERMISSIONS } from '#app/utils/organization/permissions.server.ts'
import { customersHref } from '#app/utils/people/customers-link.ts'
import { getQrOrderingFeatures } from '#app/utils/qr/access.server.ts'
import { resolveRegionalTenantApiUrls } from '#app/utils/tenant-api.server.ts'

export async function loader({ request, params }: LoaderFunctionArgs) {
	const orgSlug = params.orgSlug || ''
	// Old deep link: `/orders?order=<id>` is now the order's own page.
	const legacyId = new URL(request.url).searchParams.get('order')
	if (legacyId) throw redirect(ordersHref(orgSlug, { orderId: legacyId }))
	const organization = await requireUserOrganization(request, orgSlug, {
		id: true,
		dataRegion: true,
	})
	const userId = await requireMenuRead(request, organization.id)
	const canWrite = await userHasOrganizationPermission(
		userId,
		organization.id,
		ORG_PERMISSIONS.UPDATE_MENU_ANY,
	)
	// Provider refunds (and cancelling a paid order with a refund) need their
	// own permission and are never offered while impersonating. The action
	// and the region check again; this only shows or hides the entry points.
	const canRefund =
		!(await isImpersonating(request)) &&
		(await userHasOrganizationPermission(
			userId,
			organization.id,
			ORG_PERMISSIONS.UPDATE_ORDER_REFUND_ANY,
		))
	const link = await getOrderCustomerLinkAccess(request, orgSlug)
	const qr = await getQrOrderingFeatures(organization.id)
	const [
		orderingControls,
		slotLimitLocations,
		dailyLimitLocations,
		deliveryLocations,
	] = await Promise.all([
		loadOrderingControls(organization.id),
		loadSlotLimitLocations(organization.id),
		loadDailyLimitLocations(organization.id),
		// Own-driver deliveries (#287): empty while `delivery.in_house` is off.
		loadDeliveryLocations(organization.id),
	])
	const loyaltyEnabled = qr.enabled
		? await isLoyaltyFeatureEnabled(organization.id)
		: false
	// Catering (#124): the Catering tab shows only while the flag is on.
	const showCatering = await isCateringEnabled(organization.id)
	// Free test orders (#119): the button shows only while the flag is on.
	const testOrdersEnabled =
		(await getFeatureFlag(TEST_ORDER_FLAG, {
			organizationId: organization.id,
		})) === true
	// Guest order problem reports (#191): the Problems link shows only while on.
	const problemReportsEnabled =
		(await getFeatureFlag(ORDER_PROBLEMS_FLAG, {
			organizationId: organization.id,
		})) === true
	return data(
		{
			orgSlug,
			canWrite,
			testOrdersEnabled,
			problemReportsEnabled,
			canRefund,
			loyaltyEnabled,
			// Tabs show while QR ordering is on, even with dine-in switched off,
			// so tabs still open (and payments to check) can be settled. The
			// list renders nothing when there is nothing to show.
			showTabs: qr.enabled,
			showCatering,
			// Customers links show only to members who can open Customers.
			canViewCustomers: link.linkCustomers || link.linkGuests,
			orderingControls,
			slotLimitLocations,
			dailyLimitLocations,
			deliveryLocations,
			// The region the estimate of what a pause missed is asked of (#176).
			tenantApiUrl: resolveRegionalTenantApiUrls(organization.dataRegion)
				.tenantApiUrl,
		},
		{
			headers: { 'Cache-Control': 'private, no-store' },
		},
	)
}

export default function OrdersInbox() {
	const {
		orgSlug,
		canViewCustomers,
		canWrite,
		testOrdersEnabled,
		problemReportsEnabled,
		showTabs,
		showCatering,
		loyaltyEnabled,
		orderingControls: allOrderingControls,
		slotLimitLocations: allSlotLimitLocations,
		dailyLimitLocations: allDailyLimitLocations,
		deliveryLocations: allDeliveryLocations,
		tenantApiUrl,
	} = useLoaderData<typeof loader>()
	// The app-wide location (#226): the live board, the history and every
	// per-location panel on this page follow the sidebar switcher.
	const { activeLocationId } = useActiveLocation()
	const forLocation = <T extends { id: string }>(list: T[]) =>
		activeLocationId === 'all'
			? list
			: list.filter((location) => location.id === activeLocationId)
	const orderingControls = forLocation(allOrderingControls)
	const slotLimitLocations = forLocation(allSlotLimitLocations)
	const dailyLimitLocations = forLocation(allDailyLimitLocations)
	const deliveryLocations = forLocation(allDeliveryLocations)
	const [refreshKey, setRefreshKey] = useState(0)
	const [searchParams, setSearchParams] = useSearchParams()
	const activeTab = searchParams.get('tab') === 'history' ? 'history' : 'live'
	const navigate = useNavigate()
	const { _, i18n } = useLingui()
	const request = useOrdersClient(orgSlug)
	const [orders, setOrders] = useState<Order[]>([])
	const [loading, setLoading] = useState(true)
	const [error, setError] = useState<string | null>(null)
	const money = (cents: number, currency: string) =>
		formatMinor(cents, currency, i18n.locale)

	const refresh = useCallback(
		async (signal?: AbortSignal) => {
			try {
				const payload = z
					.object({ orders: z.array(orderSchema) })
					.parse(await request('', { signal }))
				if (signal?.aborted) return
				setOrders(payload.orders)
				setError(null)
			} catch {
				if (!signal?.aborted)
					setError(_(msg`Unable to load orders. Try again.`))
			} finally {
				if (!signal?.aborted) setLoading(false)
			}
		},
		[request, _],
	)

	useEffect(() => {
		const controller = new AbortController()
		setOrders([])
		setLoading(true)
		void refresh(controller.signal)
		// A hidden tab keeps polling while the waiting lane's chime is on: that
		// is exactly when an order that arrives has to be heard. Browsers slow a
		// hidden tab's timer down, so coming back refreshes at once too.
		const timer = window.setInterval(() => {
			if (shouldPollOrders(document.visibilityState, readSoundChoice()))
				void refresh(controller.signal)
		}, 15000)
		const onVisible = () => {
			if (document.visibilityState === 'visible')
				void refresh(controller.signal)
		}
		document.addEventListener('visibilitychange', onVisible)
		return () => {
			controller.abort()
			window.clearInterval(timer)
			document.removeEventListener('visibilitychange', onVisible)
		}
	}, [refresh])

	// A new online order chimes, shows a banner and counts in the tab title (#265).
	const alerts = useNewOrderAlerts({ orders, loading, locale: i18n.locale })
	const timeZoneOf = (orderId: string) =>
		orders.find((order) => order.id === orderId)?.timeZone ?? null

	const [hideTests, setHideTests] = useState(false)
	const [pickedTestLocationId, setTestLocationId] = useState(
		allOrderingControls[0]?.id ?? '',
	)
	const testLocationId = orderingControls.some(
		(location) => location.id === pickedTestLocationId,
	)
		? pickedTestLocationId
		: (orderingControls[0]?.id ?? '')
	const inLocation =
		activeLocationId === 'all'
			? orders
			: orders.filter((order) => order.location.id === activeLocationId)
	const visible = hideTests
		? inLocation.filter((order) => !order.isTest)
		: inLocation
	const hasTests = inLocation.some((order) => order.isTest)
	const waiting = visible.filter(
		(order) => order.status === WAITING_ORDER_STATUS,
	)
	const others = visible.filter(
		(order) => order.status !== WAITING_ORDER_STATUS,
	)

	return (
		<div className="mx-auto w-full max-w-4xl space-y-6 py-8 md:px-6 lg:px-8">
			<div className="flex items-start justify-between gap-4">
				<PageTitle
					title={_(msg`Orders`)}
					description={_(
						msg`Receive and manage menu and drop orders. Updates refresh every 15 seconds.`,
					)}
				/>
				<div className="flex flex-col items-end gap-2">
					{problemReportsEnabled ? (
						<Button
							variant="outline"
							nativeButton={false}
							render={<Link to={`/${orgSlug}/orders/problems`} />}
							data-testid="orders-problems-link"
						>
							<Icon name="message-square" className="size-4" />
							<Trans>Problems</Trans>
						</Button>
					) : null}
					{showCatering ? (
						<Button
							variant="outline"
							nativeButton={false}
							render={<Link to={`/${orgSlug}/orders/catering`} />}
							data-testid="orders-catering-link"
						>
							<Icon name="building" className="size-4" />
							<Trans>Catering</Trans>
						</Button>
					) : null}
					{testOrdersEnabled && canWrite && orderingControls.length > 0 ? (
						<div className="flex flex-col items-end gap-1">
							{orderingControls.length > 1 ? (
								<select
									aria-label={_(msg`Location for the test order`)}
									className="border-input bg-background h-8 rounded-md border px-2 text-sm"
									value={testLocationId}
									onChange={(event) => setTestLocationId(event.target.value)}
									data-testid="test-order-location"
								>
									{orderingControls.map((location) => (
										<option key={location.id} value={location.id}>
											{location.name}
										</option>
									))}
								</select>
							) : null}
							<PlaceTestOrderButton
								orgSlug={orgSlug}
								locationId={testLocationId}
							/>
						</div>
					) : null}
					<Button
						variant="outline"
						onClick={() => {
							setRefreshKey((key) => key + 1)
							void refresh()
						}}
					>
						<Trans>Refresh</Trans>
					</Button>
					<OrdersBell alerts={alerts} />
				</div>
			</div>
			<div className="border-border flex gap-2 border-b pb-2" role="tablist">
				<Button
					type="button"
					role="tab"
					aria-selected={activeTab === 'live'}
					variant={activeTab === 'live' ? 'default' : 'ghost'}
					size="sm"
					onClick={() => {
						const next = new URLSearchParams()
						setSearchParams(next, { replace: true })
					}}
				>
					<Trans>Live</Trans>
				</Button>
				<Button
					type="button"
					role="tab"
					aria-selected={activeTab === 'history'}
					variant={activeTab === 'history' ? 'default' : 'ghost'}
					size="sm"
					onClick={() => {
						const next = new URLSearchParams(searchParams)
						next.set('tab', 'history')
						setSearchParams(next, { replace: true })
					}}
					data-testid="orders-history-tab-btn"
				>
					<Trans>History</Trans>
				</Button>
			</div>
			{activeTab === 'history' ? (
				<OrderHistoryTab
					orgSlug={orgSlug}
					request={request}
					tenantApiUrl={tenantApiUrl}
				/>
			) : (
				<>
					<NewOrderBanner
						orgSlug={orgSlug}
						items={alerts.items}
						timeZoneOf={timeZoneOf}
						onOpen={alerts.dismiss}
					/>
					{error ? (
						<p role="alert" className="text-destructive text-sm">
							{error}
						</p>
					) : null}
					<WaitingLane
						orgSlug={orgSlug}
						orders={waiting}
						canWrite={canWrite}
						request={request}
						onChanged={() => void refresh()}
					/>
					{hasTests ? (
						<label className="flex items-center gap-2 text-sm">
							<input
								type="checkbox"
								checked={hideTests}
								onChange={(event) => setHideTests(event.target.checked)}
								data-testid="hide-test-orders"
							/>
							<Trans>Hide test orders</Trans>
						</label>
					) : null}
					<PrepScheduleBanner locations={orderingControls} />
					<OrderingControls
						orgSlug={orgSlug}
						locations={orderingControls}
						canWrite={canWrite}
						tenantApiUrl={tenantApiUrl}
					/>
					{slotLimitLocations.length > 0 ? (
						<SlotLimitsPanel
							orgSlug={orgSlug}
							locations={slotLimitLocations}
							canWrite={canWrite}
							request={request}
						/>
					) : null}
					{deliveryLocations.length > 0 ? (
						<DeliveriesPanel
							orgSlug={orgSlug}
							locations={deliveryLocations}
							canWrite={canWrite}
						/>
					) : null}
					{dailyLimitLocations.length > 0 ? (
						<DailyLimitsPanel
							orgSlug={orgSlug}
							locations={dailyLimitLocations}
							canWrite={canWrite}
							request={request}
						/>
					) : null}
					{showTabs ? (
						<OpenTabs
							orgSlug={orgSlug}
							canWrite={canWrite}
							refreshKey={refreshKey}
							loyaltyEnabled={loyaltyEnabled}
						/>
					) : null}
					{loading ? (
						<p role="status">
							<Trans>Loading orders…</Trans>
						</p>
					) : orders.length === 0 && !error ? (
						<div className="rounded-lg border p-8 text-center">
							<h3 className="font-medium">
								<Trans>No orders yet</Trans>
							</h3>
							<p className="text-muted-foreground mt-2 text-sm">
								<Trans>Submitted orders will appear here.</Trans>
							</p>
						</div>
					) : others.length === 0 ? null : (
						<ul
							className="divide-border divide-y rounded-lg border"
							data-testid="orders-list"
						>
							{others.map((order) => {
								const ago = relativeTime(order.createdAt, i18n.locale)
								const href = ordersHref(orgSlug, { orderId: order.id })
								return (
									<li
										key={order.id}
										className={cn('hover:bg-muted/60 relative cursor-pointer')}
										data-testid="order-row"
										onClick={() => {
											alerts.dismiss(order.id)
											void navigate(href)
										}}
									>
										<div className="flex flex-col gap-2 p-4">
											<div className="flex items-baseline justify-between gap-3">
												<Link
													to={href}
													className="focus-visible:ring-ring rounded-sm font-medium tabular-nums outline-none after:absolute after:inset-0 after:content-[''] focus-visible:ring-2"
													data-testid="order-row-link"
													onClick={(event) => {
														event.stopPropagation()
														alerts.dismiss(order.id)
													}}
												>
													<bdi dir="ltr">{order.number}</bdi>
												</Link>
												{order.isTest ? (
													<Badge
														variant="secondary"
														className="ms-2"
														data-testid="order-row-test"
													>
														{TEST_ORDER_BADGE}
													</Badge>
												) : null}
												{order.largeOrder ? (
													<Badge
														variant="secondary"
														className="ms-2"
														data-testid="order-row-large"
													>
														<Trans>Large order</Trans>
													</Badge>
												) : null}
												<span className="font-medium tabular-nums">
													<bdi>{money(order.totalCents, order.currency)}</bdi>
												</span>
											</div>
											<div className="flex items-center justify-between gap-3 text-sm">
												<span className="flex min-w-0 items-center gap-2">
													{canViewCustomers && order.customerKey ? (
														<Link
															to={customersHref(orgSlug, {
																personKey: order.customerKey,
															})}
															className="focus-visible:ring-ring relative z-10 truncate rounded-sm underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none"
															data-testid="order-row-customer-link"
															onClick={(event) => event.stopPropagation()}
														>
															{order.contact.name}
														</Link>
													) : (
														<span className="truncate">
															{order.contact.name ||
																(order.table
																	? (() => {
																			const label = order.table.label
																			return <bdi>{_(msg`Table ${label}`)}</bdi>
																		})()
																	: _(msg`Guest`))}
														</span>
													)}
													{canViewCustomers ? (
														<Badge
															variant="outline"
															data-testid="order-customer-kind"
														>
															{order.customerKey
																? _(msg`Customer`)
																: _(msg`Guest checkout`)}
														</Badge>
													) : null}
												</span>
												<span className="text-muted-foreground flex shrink-0 items-center gap-1 text-xs">
													<Icon
														name={
															order.fulfillment === 'delivery'
																? 'route'
																: order.fulfillment === 'dine_in'
																	? 'utensils'
																	: 'building'
														}
														className="size-3.5"
													/>
													{order.fulfillment === 'delivery'
														? _(msg`Delivery`)
														: order.fulfillment === 'dine_in'
															? order.table
																? (() => {
																		const label = order.table.label
																		return <bdi>{_(msg`Table ${label}`)}</bdi>
																	})()
																: _(msg`At the table`)
															: _(msg`Pickup`)}
												</span>
											</div>
											<div className="flex items-center justify-between gap-3">
												<span className="flex flex-wrap items-center gap-x-3 gap-y-1">
													<OrderStatusLabel status={order.status} />
													<PaymentStatusLabel
														status={paymentDisplayStatus(order)}
													/>
													{order.disputed ? (
														<Badge
															variant="destructive"
															data-testid="order-row-disputed"
														>
															<Trans>Disputed</Trans>
														</Badge>
													) : null}
													{order.refundStatus === 'pending' ? (
														<span className="text-warning text-xs">
															<Trans>Refund pending</Trans>
														</span>
													) : order.refundStatus === 'failed' ? (
														<span className="text-destructive text-xs">
															<Trans>Refund failed</Trans>
														</span>
													) : null}
												</span>
												<span className="text-muted-foreground text-xs">
													{ago}
												</span>
											</div>
										</div>
									</li>
								)
							})}
						</ul>
					)}
				</>
			)}
		</div>
	)
}
