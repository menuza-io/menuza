import { rsvReservations, type TenantDatabase } from '@repo/tenant-db'
import { and, count, eq, gte, inArray, lt } from 'drizzle-orm'

/**
 * Statuses of a booking that still needs a table: it is live (asked for,
 * waiting on payment or approval, booked, confirmed or the party is here) and
 * not yet finished. Cancelled, declined, expired, no-show, finished and
 * disputed ones do not block pausing a location.
 */
export const LIVE_BOOKING_STATUSES = [
	'requested',
	'pending_payment',
	'pending_approval',
	'booked',
	'confirmed',
	'arrived',
	'partially_arrived',
	'partially_seated',
	'seated',
] as const

/**
 * How many live bookings a location has from `fromDate` up to, not including,
 * `untilDate` (null: no end). A count and nothing else: no guest, no time, no
 * party. The App uses it to refuse a season pause while bookings exist (#128).
 */
export async function countUpcomingBookings(
	db: TenantDatabase,
	input: { locationId: string; fromDate: string; untilDate?: string | null },
): Promise<number> {
	const [row] = await db
		.select({ value: count() })
		.from(rsvReservations)
		.where(
			and(
				eq(rsvReservations.locationId, input.locationId),
				gte(rsvReservations.businessDate, input.fromDate),
				input.untilDate
					? lt(rsvReservations.businessDate, input.untilDate)
					: undefined,
				inArray(rsvReservations.status, [...LIVE_BOOKING_STATUSES]),
			),
		)
	return row?.value ?? 0
}
