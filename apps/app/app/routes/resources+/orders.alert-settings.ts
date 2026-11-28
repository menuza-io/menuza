import {
	DEFAULT_ORDER_ALERT_MINUTES,
	ordersAlertSettingsSchema,
	type OrdersAlertSettings,
} from '@repo/common/operator-alerts'
import { readUnstartedOrderCall } from '@repo/common/order-calls'
import { and, db, eq, OrganizationLocation } from '@repo/database'
import { type LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'
import { largeOrderAlertRuleFor } from '#app/utils/alerts/large-order.server.ts'
import { loadAlertOrganization } from '#app/utils/alerts/order-alerts.server.ts'
import { isOrderAlertsEnabled } from '#app/utils/alerts/switches.server.ts'
import { openIntervalsAround } from '#app/utils/alerts/window.ts'
import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import {
	callTarget,
	isCallRegionSupported,
	isUnstartedCallEnabled,
} from '#app/utils/orders/unstarted-call.server.ts'

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const query = z.object({ orgId: z.string().min(1).max(64) })

/**
 * `GET /resources/orders/alert-settings?orgId=`: what the region needs before it
 * looks for anything to alert about (#131, #300, #190): whether the
 * organization has the order alerts on, per location how long an order may stay
 * New, when the location is open (so the region can keep its alerts to opening
 * hours without holding any hours itself) and the large-order alert threshold.
 * Settings and times only; no guest, no member. Internal token only.
 */
export async function loader({ request }: LoaderFunctionArgs) {
	try {
		await requireInternalCommandAuth(request)
	} catch (error) {
		if (error instanceof Response && error.status === 401) return error
		throw error
	}
	const parsed = query.safeParse(
		Object.fromEntries(new URL(request.url).searchParams),
	)
	if (!parsed.success) {
		return Response.json(
			{ error: 'invalid_request' },
			{ status: 400, headers: NO_STORE },
		)
	}
	const organization = await loadAlertOrganization(parsed.data.orgId)
	if (!organization) {
		return Response.json(
			{ error: 'org_not_found' },
			{ status: 404, headers: NO_STORE },
		)
	}
	const enabled = await isOrderAlertsEnabled(organization.id)
	// "Call us if an order is not started" (#258) has its own flag and kill
	// switch, and needs a supported region: the region only looks for orders to
	// call about at locations that are listed here with it on.
	const callsEnabled =
		isCallRegionSupported(organization.dataRegion) &&
		(await isUnstartedCallEnabled(organization.id))
	const now = Date.now()
	const rows =
		enabled || callsEnabled
			? await db
					.select({
						id: OrganizationLocation.id,
						timezone: OrganizationLocation.timezone,
						isActive: OrganizationLocation.isActive,
						storeHours: OrganizationLocation.storeHours,
						onlineHours: OrganizationLocation.onlineHours,
						specialHours: OrganizationLocation.specialHours,
						orderAlertMinutes: OrganizationLocation.orderAlertMinutes,
						largeOrderAlert: OrganizationLocation.largeOrderAlert,
						onlineOrderingSettings: OrganizationLocation.onlineOrderingSettings,
						largeOrderThreshold: OrganizationLocation.largeOrderThreshold,
						largeOrderThresholdType:
							OrganizationLocation.largeOrderThresholdType,
						phone: OrganizationLocation.phone,
						unstartedOrderCall: OrganizationLocation.unstartedOrderCall,
					})
					.from(OrganizationLocation)
					.where(
						and(
							eq(OrganizationLocation.organizationId, organization.id),
							eq(OrganizationLocation.isActive, true),
						),
					)
			: []
	const body: OrdersAlertSettings = {
		enabled,
		locations: rows.map((row) => {
			const { alert, rule } = largeOrderAlertRuleFor(row)
			return {
				id: row.id,
				waitingMinutes: row.orderAlertMinutes ?? DEFAULT_ORDER_ALERT_MINUTES,
				openIntervals: openIntervalsAround(row, now),
				largeOrder:
					enabled && alert?.enabled && rule
						? { ...rule, remindMinutes: alert.remindMinutes }
						: null,
				unstartedCall: unstartedCallFor(row, callsEnabled),
			}
		}),
	}
	return Response.json(ordersAlertSettingsSchema.parse(body), {
		headers: NO_STORE,
	})
}

/** The wait, when the call is on for this location and there is a number to ring. */
function unstartedCallFor(
	row: Parameters<typeof callTarget>[0],
	callsEnabled: boolean,
) {
	if (!callsEnabled) return null
	const setting = readUnstartedOrderCall(row.unstartedOrderCall)
	if (!setting.enabled || !callTarget(row)) return null
	return { waitMinutes: setting.waitMinutes }
}
