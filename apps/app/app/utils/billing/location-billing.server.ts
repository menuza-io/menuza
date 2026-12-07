import { getFeatureFlag } from '@repo/common/feature-flags'
import {
	billedLocationQuantity,
	countBillableLocations,
	locationBillingState,
	type BillingLocationRow,
	type LocationBillingState,
} from '@repo/common/season-pause'
import {
	asc,
	db,
	desc,
	eq,
	Organization,
	OrganizationLocation,
} from '@repo/database'
import { loadLaunchChecklist } from '#app/utils/launch/launch.server.ts'

/** The system flag: new subscriptions bill per live location (#128). */
export const PER_LOCATION_BILLING_FLAG = 'billing.per_location'

/** Whether new subscriptions are priced per location. Default off; only a literal `true`. */
export async function isPerLocationBillingOn(): Promise<boolean> {
	return (await getFeatureFlag(PER_LOCATION_BILLING_FLAG, {})) === true
}

/** The model a subscription is priced by; every subscription before #128 is `seat`. */
export async function getBillingModel(
	organizationId: string,
): Promise<'seat' | 'location'> {
	const [org] = await db
		.select({ billingModel: Organization.billingModel })
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	return org?.billingModel === 'location' ? 'location' : 'seat'
}

async function loadBillingRows(organizationId: string) {
	return db
		.select({
			id: OrganizationLocation.id,
			name: OrganizationLocation.name,
			isActive: OrganizationLocation.isActive,
			liveAt: OrganizationLocation.liveAt,
			seasonPausedAt: OrganizationLocation.seasonPausedAt,
			seasonResumesAt: OrganizationLocation.seasonResumesAt,
			timezone: OrganizationLocation.timezone,
		})
		.from(OrganizationLocation)
		.where(eq(OrganizationLocation.organizationId, organizationId))
		.orderBy(
			desc(OrganizationLocation.isDefault),
			asc(OrganizationLocation.createdAt),
		)
}

/**
 * How many locations a per-location subscription bills (#128): active,
 * launched (`liveAt`, the first time the launch checklist found it live) and
 * not season-paused. Never-launched locations are free. Pure DB read: nothing
 * is stamped or charged here.
 */
export async function getOrganizationBillableLocationCount(
	organizationId: string,
	now: Date = new Date(),
): Promise<number> {
	const rows = await loadBillingRows(organizationId)
	return countBillableLocations(rows, now)
}

/**
 * Stamps `liveAt` on locations the launch checklist finds live now (it is set
 * lazily, when the checklist is read), so a location that went live is billed
 * from that moment even if nobody opened the launch page. Control-plane facts
 * only (no regional call). Several launches found together are one change.
 */
export async function ensureLocationsLaunched(
	organizationId: string,
	now: Date = new Date(),
): Promise<void> {
	await loadLaunchChecklist({ organizationId, userId: null, facts: null, now })
}

export type BillingLocationView = {
	id: string
	name: string
	state: LocationBillingState
	/** ISO date the pause ends, when paused. */
	resumesAt: string | null
}

/** Each location with its billing state, for the Billing page (#128). */
export async function loadBillingLocations(
	organizationId: string,
	now: Date = new Date(),
): Promise<{
	locations: BillingLocationView[]
	billable: number
	billed: number
}> {
	const rows = await loadBillingRows(organizationId)
	const locations = rows.map(
		(row: BillingLocationRow & { id: string; name: string }) => ({
			id: row.id,
			name: row.name,
			state: locationBillingState(row, now),
			resumesAt: row.seasonResumesAt?.toISOString() ?? null,
		}),
	)
	const billable = countBillableLocations(rows, now)
	return { locations, billable, billed: billedLocationQuantity(billable) }
}

/**
 * Called after anything that can change the billable count (a location goes
 * live, is paused, resumed, switched off or removed). A per-location
 * subscription is put back to the real count; a seat subscription is left
 * alone. The count is re-read each time and the write is the absolute
 * quantity, so concurrent changes and retries settle on the same number and
 * never change it twice. Never throws: the daily reconcile is the backstop.
 * Answers `false` when the write failed (a job can report it), `true`
 * otherwise (also when there was nothing to do).
 */
export async function syncLocationBilling(
	organizationId: string,
	now: Date = new Date(),
): Promise<boolean> {
	try {
		if ((await getBillingModel(organizationId)) !== 'location') return true
		await ensureLocationsLaunched(organizationId, now)
		// Lazy: payments.server needs the Stripe key and many modules, and
		// imports this one.
		const { updateSeatQuantity } = await import('#app/utils/payments.server.ts')
		await updateSeatQuantity(organizationId)
		return true
	} catch (error) {
		console.error('Could not update the billed locations', {
			organizationId,
			error: error instanceof Error ? error.name : 'unknown',
		})
		return false
	}
}
