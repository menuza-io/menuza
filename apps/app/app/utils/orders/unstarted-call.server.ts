import { AuditAction, auditService } from '@repo/audit'
import { getFeatureFlag } from '@repo/common/feature-flags'
import {
	ORDER_CALL_EVENTS_PATH,
	type OrderCallDecision,
	type OrderCallEvent,
	orderCallLanguageFor,
	readUnstartedOrderCall,
	toNanpE164,
	UNSTARTED_CALL_FLAG,
	UNSTARTED_CALL_HOURLY_CAP,
	UNSTARTED_CALL_HOURS_MARGIN_MS,
	type OrderStillNewEvent,
	type OrderCallStatusEvent,
} from '@repo/common/order-calls'
import {
	and,
	db,
	eq,
	OrderAttentionCall,
	Organization,
	OrganizationLocation,
	sql,
} from '@repo/database'
import { isEmailSwitchOn } from '@repo/staffing'
import { alertWindowState } from '#app/utils/alerts/window.ts'

/**
 * "Call us if an order is not started" (#258), the App half.
 *
 * The App owns the setting (per location, in `OrganizationLocation`), the policy
 * and the call log. The region finds the order and places the call; for each
 * order it asks here first (`decideOrderCall`) and tells here how the call went
 * (`recordOrderCallStatus`). Everything that crosses is an id, an order number,
 * an order type, a status or a time: never a guest's name, number, address or
 * items. Every call is also written to the activity log with those fields only.
 */

export { ORDER_CALL_EVENTS_PATH }

/** The kill switch, read live: unset or `true` is on, `false`/`0`/`off`/`no`/`disabled` is off. */
export function isUnstartedCallSwitchOn(): boolean {
	const live =
		typeof process !== 'undefined' && process.env
			? process.env.ORDER_UNSTARTED_CALL_ENABLED
			: undefined
	return isEmailSwitchOn(live)
}

/** The organization has the feature on (flag, default off) and the kill switch is not off. */
export async function isUnstartedCallEnabled(
	organizationId: string,
): Promise<boolean> {
	if (!isUnstartedCallSwitchOn()) return false
	return (
		(await getFeatureFlag(UNSTARTED_CALL_FLAG, { organizationId })) === true
	)
}

/** The voice route is US only until an in-kingdom one exists: KSA locations never see the switch. */
export const isCallRegionSupported = (dataRegion: string | null | undefined) =>
	(dataRegion ?? 'us') === 'us'

const locationColumns = {
	id: OrganizationLocation.id,
	name: OrganizationLocation.name,
	phone: OrganizationLocation.phone,
	timezone: OrganizationLocation.timezone,
	isActive: OrganizationLocation.isActive,
	storeHours: OrganizationLocation.storeHours,
	onlineHours: OrganizationLocation.onlineHours,
	specialHours: OrganizationLocation.specialHours,
	orderingPausedAt: OrganizationLocation.orderingPausedAt,
	orderingPausedUntil: OrganizationLocation.orderingPausedUntil,
	unstartedOrderCall: OrganizationLocation.unstartedOrderCall,
}

export type CallLocation = {
	id: string
	name: string
	phone: string | null
	timezone: string | null
	isActive: boolean
	storeHours: string | null
	onlineHours: string | null
	specialHours: string | null
	orderingPausedAt: Date | null
	orderingPausedUntil: Date | null
	unstartedOrderCall: string | null
}

export async function loadCallLocation(
	organizationId: string,
	locationId: string,
): Promise<CallLocation | null> {
	const [row] = await db
		.select(locationColumns)
		.from(OrganizationLocation)
		.where(
			and(
				eq(OrganizationLocation.id, locationId),
				eq(OrganizationLocation.organizationId, organizationId),
			),
		)
		.limit(1)
	return row ?? null
}

/** The number a call rings: the one typed in the setting, else the location's own phone. */
export function callTarget(
	location: Pick<CallLocation, 'phone' | 'unstartedOrderCall'>,
): string | null {
	const setting = readUnstartedOrderCall(location.unstartedOrderCall)
	return setting.phone ?? toNanpE164(location.phone)
}

export function isLocationPaused(location: CallLocation, now: number): boolean {
	if (!location.orderingPausedAt) return false
	const until = location.orderingPausedUntil?.getTime() ?? null
	return until === null || until > now
}

async function loadCallOrganization(organizationId: string) {
	const [organization] = await db
		.select({
			id: Organization.id,
			dataRegion: Organization.dataRegion,
			siteDefaultLocale: Organization.siteDefaultLocale,
			active: Organization.active,
		})
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	return organization ?? null
}

/**
 * May the region call about this order, and where? The setting must be on, the
 * feature enabled, the region supported, the location in service, not paused,
 * inside its opening hours plus 30 minutes. The hourly cap is taken with the
 * slot itself (`reserveOrderCall`), not read here. A reason
 * means "not now": the region asks again later.
 */
export async function decideOrderCall(
	event: OrderStillNewEvent,
	now: number = Date.now(),
): Promise<OrderCallDecision> {
	const organization = await loadCallOrganization(event.orgId)
	if (!organization?.active) return { allowed: false, reason: 'disabled' }
	if (!isCallRegionSupported(organization.dataRegion)) {
		return { allowed: false, reason: 'unsupported_region' }
	}
	if (!(await isUnstartedCallEnabled(organization.id))) {
		return { allowed: false, reason: 'disabled' }
	}
	const location = await loadCallLocation(organization.id, event.locationId)
	if (!location?.isActive) return { allowed: false, reason: 'disabled' }
	const setting = readUnstartedOrderCall(location.unstartedOrderCall)
	if (!setting.enabled) return { allowed: false, reason: 'disabled' }
	const phone = callTarget(location)
	if (!phone) return { allowed: false, reason: 'no_number' }
	// A paused location is never called about.
	if (isLocationPaused(location, now))
		return { allowed: false, reason: 'paused' }
	// Opening hours plus 30 minutes; a location with no hours set is always "inside".
	if (
		alertWindowState(location, now, UNSTARTED_CALL_HOURS_MARGIN_MS) ===
		'outside'
	) {
		return { allowed: false, reason: 'outside_hours' }
	}
	return {
		allowed: true,
		phone,
		language: orderCallLanguageFor(organization.siteDefaultLocale),
	}
}

/** Writes the call to the log and to the activity log: order number, place, attempt, status. */
async function audit(input: {
	organizationId: string
	userId?: string | null
	locationId: string
	orderNumber: string | null
	attempt: number
	status: string
	test?: boolean
}) {
	await auditService
		.log({
			action: AuditAction.ORDER_UNSTARTED_CALL_EVENT,
			userId: input.userId ?? null,
			organizationId: input.organizationId,
			resourceType: 'organization_location',
			resourceId: input.locationId,
			// The words are fixed; the variable parts are in the metadata only.
			details: input.test
				? 'Test call about an order that is not started'
				: 'Call about an order that is not started',
			// Ids, an order number, a status and an attempt: no guest field exists here.
			metadata: {
				orderNumber: input.orderNumber,
				attempt: input.attempt,
				status: input.status,
				test: input.test === true,
			},
		})
		.catch((error: unknown) => {
			console.error(
				'Order call audit failed',
				error instanceof Error ? error.message : String(error),
			)
		})
}

/**
 * The call was allowed: take the slot and write the first line of the order's
 * call history in ONE statement, so a rush of orders cannot all see the same
 * count and each be told yes. The row is inserted only while the location has
 * fewer than the hourly cap of calls in the last hour; the answer is whether it
 * was. The same `callRef` asked twice (a retry) keeps its one slot.
 */
export async function reserveOrderCall(
	event: OrderStillNewEvent,
	now: number = Date.now(),
): Promise<boolean> {
	const [existing] = await db
		.select({ id: OrderAttentionCall.id })
		.from(OrderAttentionCall)
		.where(eq(OrderAttentionCall.callRef, event.callRef))
		.limit(1)
	if (existing) return true
	const since = now - 60 * 60_000
	const rows = await db.all<{ id: string }>(sql`
		INSERT INTO "OrderAttentionCall"
			("id", "organizationId", "locationId", "orderId", "orderNumber", "attempt",
			 "callRef", "status", "test", "createdAt", "updatedAt")
		SELECT ${crypto.randomUUID()}, ${event.orgId}, ${event.locationId}, ${event.orderId},
			${event.orderNumber}, ${event.attempt}, ${event.callRef}, 'requested', 0, ${now}, ${now}
		WHERE (
			SELECT count(*) FROM "OrderAttentionCall"
			WHERE "locationId" = ${event.locationId} AND "test" = 0 AND "createdAt" >= ${since}
		) < ${UNSTARTED_CALL_HOURLY_CAP}
		RETURNING "id"
	`)
	if (rows.length === 0) return false
	await audit({
		organizationId: event.orgId,
		locationId: event.locationId,
		orderNumber: event.orderNumber,
		attempt: event.attempt,
		status: 'requested',
	})
	return true
}

/** The region says how the call went: answered, confirmed, unanswered or failed. */
export async function recordOrderCallStatus(
	event: OrderCallStatusEvent,
): Promise<boolean> {
	const at = new Date(event.atMs)
	const ended = event.status !== 'answered' && event.status !== 'requested'
	const updated = await db
		.update(OrderAttentionCall)
		.set({
			status: event.status,
			...(ended ? { endedAt: at } : {}),
			...(event.status === 'confirmed' ? { confirmedAt: at } : {}),
		})
		.where(
			and(
				eq(OrderAttentionCall.callRef, event.callRef),
				eq(OrderAttentionCall.organizationId, event.orgId),
				// A confirmation is final: a late "no answer" never undoes it.
				sql`${OrderAttentionCall.status} <> 'confirmed'`,
			),
		)
		.returning({ id: OrderAttentionCall.id })
	if (updated.length === 0) return false
	await audit({
		organizationId: event.orgId,
		locationId: event.locationId,
		orderNumber: event.orderNumber,
		attempt: event.attempt,
		status: event.status,
	})
	return true
}

/** "Call me now" is logged too, with no order. */
export async function recordTestCall(input: {
	organizationId: string
	locationId: string
	callRef: string
	userId: string
	now?: number
}) {
	await db
		.insert(OrderAttentionCall)
		.values({
			organizationId: input.organizationId,
			locationId: input.locationId,
			orderId: null,
			orderNumber: null,
			attempt: 1,
			callRef: `test-${input.callRef}`,
			status: 'requested',
			test: true,
			createdAt: new Date(input.now ?? Date.now()),
		})
		.onConflictDoNothing()
	await audit({
		organizationId: input.organizationId,
		userId: input.userId,
		locationId: input.locationId,
		orderNumber: null,
		attempt: 1,
		status: 'requested',
		test: true,
	})
}

export type { OrderCallEvent }
