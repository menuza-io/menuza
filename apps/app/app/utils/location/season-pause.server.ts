import { AuditAction, auditService } from '@repo/audit'
import {
	isResumeDue,
	isResumeNoticeDue,
	isSeasonPaused,
	localMidnightUtc,
	SEASON_RESUME_NOTICE_DAYS,
	seasonPauseEndsAt,
	validateSeasonPauseLength,
} from '@repo/common/season-pause'
import {
	and,
	asc,
	db,
	eq,
	isNotNull,
	isNull,
	lte,
	or,
	Organization,
	OrganizationLocation,
} from '@repo/database'
import { locationLocalClock } from '@repo/opening-hours'
import { RESERVATIONS_PERMISSIONS } from '@repo/reservations'
import { syncLocationBilling } from '#app/utils/billing/location-billing.server.ts'
import { recordOrganizationEvent } from '#app/utils/organization-events.server.ts'
import {
	resolveOrganizationOwners,
	sendPlanNotice,
	type NoticeDeps,
} from '#app/utils/plan-notices/notify.server.ts'
import {
	getReservationsFeatureState,
	notifyReservationsContextChanged,
} from '#app/utils/reservations/access.server.ts'
import { mintReservationsToken } from '#app/utils/reservations/token.server.ts'
import { purgeOrganizationSiteCache } from '#app/utils/sites/kv-cache.server.ts'

const DAY_MS = 86_400_000
/** Nine months is at least 273 days; less the notice window and a margin. */
const OPEN_ENDED_DUE_AFTER_DAYS = 250
/** Most pauses one daily run looks at; the next run takes the rest. */
const SEASON_RESUME_BATCH = 2000

export type SeasonPauseError =
	| 'location_not_found'
	| 'location_inactive'
	| 'already_paused'
	| 'not_paused'
	| 'last_active_location'
	| 'invalid_pause_length'
	| 'future_bookings_exist'
	| 'bookings_check_unavailable'

export type SeasonPauseResult =
	| { ok: true; resumesOn: string | null }
	| { ok: false; error: SeasonPauseError; bookings?: number }

export const SEASON_PAUSE_STATUS: Record<SeasonPauseError, number> = {
	location_not_found: 404,
	location_inactive: 409,
	already_paused: 409,
	not_paused: 409,
	last_active_location: 409,
	invalid_pause_length: 422,
	future_bookings_exist: 409,
	bookings_check_unavailable: 503,
}

type Organization_ = {
	id: string
	slug: string
	dataRegion: string | null
}

export type BookingCounter = (input: {
	organization: Organization_
	actorId: string
	locationId: string
	fromDate: string
	untilDate: string | null
}) => Promise<number | null>

/**
 * How many live bookings the location has in the pause window, asked of the
 * region with the reservations operator token (#128). The token is minted here
 * on the server for this one question (read grant, one location, never sent to
 * a browser) and the answer is a count and nothing else. `null`: the region
 * could not answer. With reservations off for the organization there is
 * nothing to count (the booking pages are off too), so the answer is zero.
 */
export const countFutureBookings: BookingCounter = async ({
	organization,
	actorId,
	locationId,
	fromDate,
	untilDate,
}) => {
	const features = await getReservationsFeatureState(organization.id)
	if (!features.enabled) return 0
	try {
		const minted = await mintReservationsToken({
			organizationId: organization.id,
			userId: actorId,
			dataRegion: organization.dataRegion,
			scope: 'book',
			grants: [RESERVATIONS_PERMISSIONS.READ_RESERVATION],
			locationIds: [locationId],
			features,
			impersonated: false,
		})
		const query = new URLSearchParams({ locationId, from: fromDate })
		if (untilDate) query.set('until', untilDate)
		const response = await fetch(
			`${minted.tenantApiUrl}/operator/reservations/book/upcoming-count?${query}`,
			{
				headers: { Authorization: `Bearer ${minted.jwt}` },
				redirect: 'manual',
				signal: AbortSignal.timeout(10_000),
			},
		)
		if (!response.ok) return null
		const body = (await response.json()) as { count?: unknown }
		return typeof body.count === 'number' && body.count >= 0 ? body.count : null
	} catch {
		return null
	}
}

async function refreshPublicCaches(organization: Organization_) {
	await Promise.allSettled([
		purgeOrganizationSiteCache(organization.id, organization.slug),
		notifyReservationsContextChanged(organization.id, 'locations'),
	])
}

/**
 * Pauses a location for the season (#128). The caller has checked
 * `update:settings:any` and the billing-admin role. Refused when:
 *
 * - it is the organization's only active location (`last_active_location`:
 *   pause the subscription through the billing portal instead);
 * - the pause is shorter than 30 days or longer than 9 months
 *   (`invalid_pause_length`; "until I resume" lasts nine months at most);
 * - live bookings exist from the pause start (or inside the dated window)
 *   (`future_bookings_exist`, a count from the region; a region that cannot
 *   answer refuses too, so nothing is paused on a guess).
 *
 * The pause is one compare-and-set write, so two admins pausing at once pause
 * once. A paused location keeps all its data and settings and is not billed
 * (the plan-level reduced price is a hook, not built). The billing quantity,
 * the public site, the region contexts and the owners are updated after.
 */
export async function pauseSeason(
	{
		organization,
		actorId,
		locationId,
		resumeDate,
		request,
		now = new Date(),
	}: {
		organization: Organization_
		actorId: string
		locationId: string
		/** `YYYY-MM-DD`, the location's calendar; null is "until I resume". */
		resumeDate: string | null
		request?: Request
		now?: Date
	},
	deps: { countBookings?: BookingCounter } = {},
): Promise<SeasonPauseResult> {
	const locations = await db
		.select({
			id: OrganizationLocation.id,
			name: OrganizationLocation.name,
			timezone: OrganizationLocation.timezone,
			isActive: OrganizationLocation.isActive,
			seasonPausedAt: OrganizationLocation.seasonPausedAt,
			seasonResumesAt: OrganizationLocation.seasonResumesAt,
		})
		.from(OrganizationLocation)
		.where(eq(OrganizationLocation.organizationId, organization.id))
	const location = locations.find((row) => row.id === locationId)
	if (!location) return { ok: false, error: 'location_not_found' }
	const timeZone = location.timezone || 'UTC'
	if (!location.isActive) return { ok: false, error: 'location_inactive' }
	if (isSeasonPaused(location, timeZone, now)) {
		return { ok: false, error: 'already_paused' }
	}
	const stillActive = locations.filter(
		(row) =>
			row.id !== locationId &&
			row.isActive &&
			!isSeasonPaused(row, row.timezone || 'UTC', now),
	)
	if (stillActive.length === 0) {
		return { ok: false, error: 'last_active_location' }
	}

	const startDate = locationLocalClock(now.getTime(), timeZone).date
	const length = validateSeasonPauseLength({ startDate, resumeDate })
	if (!length.ok) return { ok: false, error: length.error }

	const counted = await (deps.countBookings ?? countFutureBookings)({
		organization,
		actorId,
		locationId,
		fromDate: startDate,
		untilDate: resumeDate,
	})
	if (counted === null)
		return { ok: false, error: 'bookings_check_unavailable' }
	if (counted > 0) {
		return { ok: false, error: 'future_bookings_exist', bookings: counted }
	}

	const resumesAt = resumeDate ? localMidnightUtc(resumeDate, timeZone) : null
	// A pause that already ended but was not cleared by the job yet is replaced.
	const written = await db
		.update(OrganizationLocation)
		.set({ seasonPausedAt: now, seasonResumesAt: resumesAt })
		.where(
			and(
				eq(OrganizationLocation.id, locationId),
				eq(OrganizationLocation.organizationId, organization.id),
				location.seasonPausedAt
					? eq(OrganizationLocation.seasonPausedAt, location.seasonPausedAt)
					: isNull(OrganizationLocation.seasonPausedAt),
			),
		)
		.returning({ id: OrganizationLocation.id })
	if (written.length === 0) return { ok: false, error: 'already_paused' }

	await auditService.log({
		action: AuditAction.LOCATION_SEASON_PAUSED,
		userId: actorId,
		organizationId: organization.id,
		resourceType: 'location',
		resourceId: locationId,
		details: `Location paused for the season${resumeDate ? ` until ${resumeDate}` : ''}`,
		metadata: { locationId, resumesOn: resumeDate },
		request,
	})
	await recordOrganizationEvent({
		organizationId: organization.id,
		locationId,
		kind: 'location_season_paused',
		payload: { resumesOn: resumeDate },
		dedupeKey: `season-paused:${locationId}:${now.getTime()}`,
		at: now,
	})
	await refreshPublicCaches(organization)
	await syncLocationBilling(organization.id, now)
	return { ok: true, resumesOn: resumeDate }
}

/**
 * Resumes a season-paused location (#128), by hand or on its date. One
 * compare-and-set clears the pause, so a second admin, a retry or the daily
 * job running at the same moment resume once. Ordering and booking return, and
 * so does billing (the quantity is put back to the real count). Owners are
 * told once.
 */
export async function resumeSeason(
	{
		organization,
		locationId,
		actorId,
		automatic,
		request,
		now = new Date(),
		syncBilling = true,
	}: {
		organization: Organization_
		locationId: string
		actorId: string | null
		automatic: boolean
		request?: Request
		now?: Date
		/** The daily job syncs once per organization after its loop instead. */
		syncBilling?: boolean
	},
	deps?: NoticeDeps,
): Promise<SeasonPauseResult> {
	const [location] = await db
		.select({
			id: OrganizationLocation.id,
			name: OrganizationLocation.name,
			seasonPausedAt: OrganizationLocation.seasonPausedAt,
		})
		.from(OrganizationLocation)
		.where(
			and(
				eq(OrganizationLocation.id, locationId),
				eq(OrganizationLocation.organizationId, organization.id),
			),
		)
		.limit(1)
	if (!location) return { ok: false, error: 'location_not_found' }
	if (!location.seasonPausedAt) return { ok: false, error: 'not_paused' }
	const cleared = await db
		.update(OrganizationLocation)
		.set({ seasonPausedAt: null, seasonResumesAt: null })
		.where(
			and(
				eq(OrganizationLocation.id, locationId),
				eq(OrganizationLocation.seasonPausedAt, location.seasonPausedAt),
			),
		)
		.returning({ id: OrganizationLocation.id })
	if (cleared.length === 0) return { ok: false, error: 'not_paused' }

	if (actorId) {
		await auditService.log({
			action: AuditAction.LOCATION_SEASON_RESUMED,
			userId: actorId,
			organizationId: organization.id,
			resourceType: 'location',
			resourceId: locationId,
			details: 'Location resumed after a season pause',
			metadata: { locationId, automatic },
			request,
		})
	}
	const key = `season-resumed:${locationId}:${location.seasonPausedAt.getTime()}`
	const first = await recordOrganizationEvent({
		organizationId: organization.id,
		locationId,
		kind: 'location_season_resumed',
		payload: { automatic },
		dedupeKey: key,
		at: now,
	})
	await refreshPublicCaches(organization)
	if (syncBilling) await syncLocationBilling(organization.id, now)
	if (first) {
		await sendPlanNotice(
			{
				organizationId: organization.id,
				kind: 'season_resumed',
				entityId: key,
				recipients: await resolveOrganizationOwners(organization.id, now),
				params: { locationName: location.name },
				locationId,
			},
			deps,
		)
	}
	return { ok: true, resumesOn: null }
}

/**
 * The daily job (#128, the existing 03:00 slot). It tells the owners seven days
 * before an automatic resume (once per pause, whatever number of runs), then
 * resumes every location whose date has come. Idempotent: a re-run changes
 * and sends nothing more.
 */
export async function runSeasonResume(
	{ now = new Date() }: { now?: Date } = {},
	deps?: NoticeDeps,
) {
	const result = { noticed: 0, resumed: 0, billingFailed: 0 }
	// Only pauses that can be near their end: a fixed resume date inside the
	// notice window, or an open-ended pause old enough to reach its nine-month
	// cap (the margin covers the time zone and month lengths). Without this the
	// set would be every paused location and a long season would starve the
	// ones that are due. Ordered, so a capped run continues where it stopped.
	const horizon = new Date(
		now.getTime() + (SEASON_RESUME_NOTICE_DAYS + 1) * DAY_MS,
	)
	const cappedBefore = new Date(
		now.getTime() - OPEN_ENDED_DUE_AFTER_DAYS * DAY_MS,
	)
	const resumedOrganizations = new Map<string, Organization_>()
	const rows = await db
		.select({
			id: OrganizationLocation.id,
			name: OrganizationLocation.name,
			timezone: OrganizationLocation.timezone,
			organizationId: OrganizationLocation.organizationId,
			seasonPausedAt: OrganizationLocation.seasonPausedAt,
			seasonResumesAt: OrganizationLocation.seasonResumesAt,
			orgSlug: Organization.slug,
			orgRegion: Organization.dataRegion,
		})
		.from(OrganizationLocation)
		.innerJoin(
			Organization,
			eq(Organization.id, OrganizationLocation.organizationId),
		)
		.where(
			and(
				isNotNull(OrganizationLocation.seasonPausedAt),
				or(
					lte(OrganizationLocation.seasonResumesAt, horizon),
					and(
						isNull(OrganizationLocation.seasonResumesAt),
						lte(OrganizationLocation.seasonPausedAt, cappedBefore),
					),
				),
			),
		)
		.orderBy(asc(OrganizationLocation.id))
		.limit(SEASON_RESUME_BATCH)
	for (const row of rows) {
		const timeZone = row.timezone || 'UTC'
		const organization = {
			id: row.organizationId,
			slug: row.orgSlug,
			dataRegion: row.orgRegion,
		}
		if (isResumeDue(row, timeZone, now)) {
			const resumed = await resumeSeason(
				{
					organization,
					locationId: row.id,
					actorId: null,
					automatic: true,
					now,
					syncBilling: false,
				},
				deps,
			)
			if (resumed.ok) {
				result.resumed += 1
				resumedOrganizations.set(organization.id, organization)
			}
			continue
		}
		if (isResumeNoticeDue(row, timeZone, now)) {
			const end = seasonPauseEndsAt(row, timeZone)!
			const resumesOn = locationLocalClock(end.getTime(), timeZone).date
			const key = `season-notice:${row.id}:${row.seasonPausedAt!.getTime()}:${resumesOn}`
			const claimed = await recordOrganizationEvent({
				organizationId: organization.id,
				locationId: row.id,
				kind: 'location_season_notice',
				payload: { resumesOn },
				dedupeKey: key,
				at: now,
			})
			if (!claimed) continue
			await sendPlanNotice(
				{
					organizationId: organization.id,
					kind: 'season_resume_soon',
					entityId: key,
					recipients: await resolveOrganizationOwners(organization.id, now),
					params: { locationName: row.name, date: resumesOn },
					locationId: row.id,
				},
				deps,
			)
			result.noticed += 1
		}
	}
	// Billing: one absolute quantity write per organization, whatever number of
	// its locations reopened. A failed write is counted so the job result shows it
	// (the daily reconcile settles it either way).
	for (const organization of resumedOrganizations.values()) {
		if (!(await syncLocationBilling(organization.id, now))) {
			result.billingFailed += 1
		}
	}
	return result
}
