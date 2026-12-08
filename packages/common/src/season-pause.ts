import { locationLocalClock } from '@repo/opening-hours'
import { addDays, zonedLocalToUtc } from '@repo/zoned-time'

/**
 * Season pause and location billing (#128), pure rules. A seasonal location
 * (a beach or ski place that closes for months) is paused with a resume date
 * or "until I resume": it takes no orders or bookings, keeps all its data, and
 * is not billed. This is not the 7-day "pause online orders" switch
 * (`orderingPausedUntil`) and not the Google "temporarily closed" flag.
 */

export const SEASON_PAUSE_MIN_DAYS = 30
export const SEASON_PAUSE_MAX_MONTHS = 9
/** Owners are told this many days before an automatic resume. */
export const SEASON_RESUME_NOTICE_DAYS = 7

const DAY_MS = 86_400_000
const DATE = /^\d{4}-\d{2}-\d{2}$/

export type SeasonPauseRow = {
	seasonPausedAt: Date | null
	seasonResumesAt: Date | null
}

/** `YYYY-MM-DD` plus calendar months (day clamped to the month's length). */
export function addCalendarMonths(date: string, months: number): string {
	const [y = 1970, m = 1, d = 1] = date.split('-').map(Number)
	const index = y * 12 + (m - 1) + months
	const year = Math.floor(index / 12)
	const month = (index % 12) + 1
	const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
	const pad = (n: number) => String(n).padStart(2, '0')
	return `${year}-${pad(month)}-${pad(Math.min(d, last))}`
}

/** Whole days from one calendar date to a later one. */
export function daysBetween(from: string, to: string): number {
	const [fy = 1970, fm = 1, fd = 1] = from.split('-').map(Number)
	const [ty = 1970, tm = 1, td = 1] = to.split('-').map(Number)
	return Math.round(
		(Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / DAY_MS,
	)
}

/**
 * Minimum 30 days, maximum 9 months, from the pause start to the resume date
 * (both local calendar dates of the location). No resume date ("until I
 * resume") is always allowed here: it lasts at most nine months too, see
 * `seasonPauseEndsAt`.
 */
export function validateSeasonPauseLength(input: {
	startDate: string
	resumeDate: string | null
}): { ok: true } | { ok: false; error: 'invalid_pause_length' } {
	if (input.resumeDate === null) return { ok: true }
	if (!DATE.test(input.startDate) || !DATE.test(input.resumeDate)) {
		return { ok: false, error: 'invalid_pause_length' }
	}
	if (daysBetween(input.startDate, input.resumeDate) < SEASON_PAUSE_MIN_DAYS) {
		return { ok: false, error: 'invalid_pause_length' }
	}
	if (
		input.resumeDate >
		addCalendarMonths(input.startDate, SEASON_PAUSE_MAX_MONTHS)
	) {
		return { ok: false, error: 'invalid_pause_length' }
	}
	return { ok: true }
}

/**
 * When a season pause ends by itself: the resume date, or, for "until I
 * resume", nine months after it started (a pause never lasts longer).
 */
export function seasonPauseEndsAt(
	row: SeasonPauseRow,
	timeZone: string,
): Date | null {
	if (!row.seasonPausedAt) return null
	if (row.seasonResumesAt) return row.seasonResumesAt
	const start = locationLocalClock(row.seasonPausedAt.getTime(), timeZone).date
	const end = addCalendarMonths(start, SEASON_PAUSE_MAX_MONTHS)
	const [y, m, d] = end.split('-').map(Number) as [number, number, number]
	return new Date(zonedLocalToUtc(y, m, d, 0, 0, timeZone))
}

/** The location's local midnight that opens `date` (`YYYY-MM-DD`). */
export function localMidnightUtc(date: string, timeZone: string): Date {
	const [y, m, d] = date.split('-').map(Number) as [number, number, number]
	return new Date(zonedLocalToUtc(y, m, d, 0, 0, timeZone))
}

/**
 * A pause is in force from `seasonPausedAt` until its end. A pause whose date
 * has come is over even before the daily job clears it, so ordering, booking
 * and billing all return on the date itself.
 */
export function isSeasonPaused(
	row: SeasonPauseRow,
	timeZone: string,
	now: Date = new Date(),
): boolean {
	if (!row.seasonPausedAt) return false
	const end = seasonPauseEndsAt(row, timeZone)
	return end === null || end.getTime() > now.getTime()
}

/** What the region and Sites read: local dates, `until` null for open ended. */
export type SeasonClosure = { from: string; until: string | null }

/**
 * The closure as published to the regions and Sites (#128): the location's
 * local start date and resume date. Open-ended pauses keep `until` null (the
 * site says "Closed for the season"); the daily job resumes them after nine
 * months.
 */
export function seasonClosureFor(
	row: SeasonPauseRow,
	timeZone: string,
	now: Date = new Date(),
): SeasonClosure | null {
	if (!row.seasonPausedAt || !isSeasonPaused(row, timeZone, now)) return null
	return {
		from: locationLocalClock(row.seasonPausedAt.getTime(), timeZone).date,
		until: row.seasonResumesAt
			? locationLocalClock(row.seasonResumesAt.getTime(), timeZone).date
			: null,
	}
}

/** True once the 7-day notice is due for an automatic resume and not yet past. */
export function isResumeNoticeDue(
	row: SeasonPauseRow,
	timeZone: string,
	now: Date = new Date(),
): boolean {
	const end = seasonPauseEndsAt(row, timeZone)
	if (!end) return false
	const until = end.getTime() - now.getTime()
	return until > 0 && until <= SEASON_RESUME_NOTICE_DAYS * DAY_MS
}

/** True when the pause's date has come: the daily job resumes the location. */
export function isResumeDue(
	row: SeasonPauseRow,
	timeZone: string,
	now: Date = new Date(),
): boolean {
	const end = seasonPauseEndsAt(row, timeZone)
	return end !== null && end.getTime() <= now.getTime()
}

/** The earliest date a pause started now may resume (30 days on). */
export function earliestResumeDate(startDate: string): string {
	return addDays(startDate, SEASON_PAUSE_MIN_DAYS)
}

export type LocationBillingState =
	| 'active' // live and billed
	| 'paused' // season paused: not billed
	| 'not_launched' // never went live: free
	| 'inactive' // switched off: not billed

export type BillingLocationRow = SeasonPauseRow & {
	isActive: boolean
	/** `OrganizationLocation.liveAt`: the first time the launch checklist found it live. */
	liveAt: Date | null
	timezone: string
}

/**
 * The billing state of one location (#128). Never-launched locations are free,
 * a switched-off location is not billed, and a season-paused one is not billed
 * (the plan-level reduced "paused" price is a documented hook, not built).
 */
export function locationBillingState(
	row: BillingLocationRow,
	now: Date = new Date(),
): LocationBillingState {
	if (!row.liveAt) return 'not_launched'
	if (!row.isActive) return 'inactive'
	if (isSeasonPaused(row, row.timezone, now)) return 'paused'
	return 'active'
}

/** The locations a per-location subscription bills for: active, launched, not paused. */
export function countBillableLocations(
	rows: readonly BillingLocationRow[],
	now: Date = new Date(),
): number {
	return rows.filter((row) => locationBillingState(row, now) === 'active')
		.length
}

/** A per-location subscription always bills at least one location. */
export function billedLocationQuantity(billable: number): number {
	return Math.max(1, billable)
}
