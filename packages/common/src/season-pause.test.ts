import { describe, expect, it } from 'vitest'
import { isLocationOpenForOrdering } from './location-availability.ts'
import {
	publicLocationContextSchema,
	validateScheduledFor,
} from './restaurant-orders.ts'
import {
	addCalendarMonths,
	billedLocationQuantity,
	countBillableLocations,
	daysBetween,
	isResumeDue,
	isResumeNoticeDue,
	isSeasonPaused,
	locationBillingState,
	seasonClosureFor,
	seasonPauseEndsAt,
	validateSeasonPauseLength,
	type BillingLocationRow,
} from './season-pause.ts'

const NY = 'America/New_York'
const at = (iso: string) => new Date(iso)

describe('pause length (#128)', () => {
	it('needs at least 30 days and at most 9 months', () => {
		const start = '2027-01-10'
		expect(
			validateSeasonPauseLength({ startDate: start, resumeDate: '2027-02-08' }),
		).toEqual({
			ok: false,
			error: 'invalid_pause_length',
		})
		expect(
			validateSeasonPauseLength({ startDate: start, resumeDate: '2027-02-09' }),
		).toEqual({
			ok: true,
		})
		expect(
			validateSeasonPauseLength({ startDate: start, resumeDate: '2027-10-10' }),
		).toEqual({
			ok: true,
		})
		expect(
			validateSeasonPauseLength({ startDate: start, resumeDate: '2027-10-11' }),
		).toEqual({
			ok: false,
			error: 'invalid_pause_length',
		})
		expect(
			validateSeasonPauseLength({ startDate: start, resumeDate: 'soon' }),
		).toEqual({
			ok: false,
			error: 'invalid_pause_length',
		})
	})

	it('"until I resume" is allowed and lasts nine months at most', () => {
		expect(
			validateSeasonPauseLength({ startDate: '2027-01-10', resumeDate: null }),
		).toEqual({
			ok: true,
		})
		const row = {
			seasonPausedAt: at('2027-01-10T17:00:00Z'),
			seasonResumesAt: null,
		}
		expect(seasonPauseEndsAt(row, NY)?.toISOString()).toBe(
			'2027-10-10T04:00:00.000Z',
		)
		expect(isSeasonPaused(row, NY, at('2027-09-01T00:00:00Z'))).toBe(true)
		expect(isSeasonPaused(row, NY, at('2027-10-11T00:00:00Z'))).toBe(false)
		expect(isResumeDue(row, NY, at('2027-10-11T00:00:00Z'))).toBe(true)
	})

	it('calendar months clamp to the length of the month', () => {
		expect(addCalendarMonths('2027-05-31', 9)).toBe('2028-02-29')
		expect(addCalendarMonths('2027-01-31', 1)).toBe('2027-02-28')
		expect(daysBetween('2027-01-10', '2027-02-09')).toBe(30)
	})
})

describe('the pause in time', () => {
	const row = {
		seasonPausedAt: at('2027-01-10T17:00:00Z'),
		seasonResumesAt: at('2027-03-01T05:00:00Z'), // local midnight, New York
	}

	it('is in force until the resume date, which is open again even before the job runs', () => {
		expect(isSeasonPaused(row, NY, at('2027-02-28T23:00:00Z'))).toBe(true)
		expect(isSeasonPaused(row, NY, at('2027-03-01T05:00:00Z'))).toBe(false)
		expect(isResumeDue(row, NY, at('2027-03-01T05:00:01Z'))).toBe(true)
		expect(
			isSeasonPaused({ seasonPausedAt: null, seasonResumesAt: null }, NY),
		).toBe(false)
	})

	it('publishes local dates, and nothing once it is over', () => {
		expect(seasonClosureFor(row, NY, at('2027-02-01T12:00:00Z'))).toEqual({
			from: '2027-01-10',
			until: '2027-03-01',
		})
		expect(seasonClosureFor(row, NY, at('2027-03-02T12:00:00Z'))).toBeNull()
	})

	it('the 7-day notice is due in the last week only', () => {
		expect(isResumeNoticeDue(row, NY, at('2027-02-20T00:00:00Z'))).toBe(false)
		expect(isResumeNoticeDue(row, NY, at('2027-02-22T12:00:00Z'))).toBe(true)
		expect(isResumeNoticeDue(row, NY, at('2027-03-02T00:00:00Z'))).toBe(false)
	})
})

describe('what a location is billed (#128)', () => {
	const base: BillingLocationRow = {
		isActive: true,
		liveAt: at('2026-12-01T00:00:00Z'),
		seasonPausedAt: null,
		seasonResumesAt: null,
		timezone: NY,
	}
	const now = at('2027-02-01T12:00:00Z')

	it('a live location is billed, a never launched one is free', () => {
		expect(locationBillingState(base, now)).toBe('active')
		expect(locationBillingState({ ...base, liveAt: null }, now)).toBe(
			'not_launched',
		)
	})

	it('a season-paused location is not billed, and is billed again on the resume date', () => {
		const paused = {
			...base,
			seasonPausedAt: at('2027-01-10T17:00:00Z'),
			seasonResumesAt: at('2027-03-01T05:00:00Z'),
		}
		expect(locationBillingState(paused, now)).toBe('paused')
		expect(locationBillingState(paused, at('2027-03-01T05:00:00Z'))).toBe(
			'active',
		)
	})

	it('a switched-off location is not billed', () => {
		expect(locationBillingState({ ...base, isActive: false }, now)).toBe(
			'inactive',
		)
	})

	it('counts only the billable ones, and a subscription always bills at least one', () => {
		const rows: BillingLocationRow[] = [
			base,
			{ ...base },
			{ ...base, liveAt: null },
			{
				...base,
				seasonPausedAt: at('2027-01-10T17:00:00Z'),
				seasonResumesAt: null,
			},
			{ ...base, isActive: false },
		]
		expect(countBillableLocations(rows, now)).toBe(2)
		expect(billedLocationQuantity(0)).toBe(1)
		expect(billedLocationQuantity(3)).toBe(3)
	})
})

describe('a season-paused location takes no orders (#128)', () => {
	const open = [
		'monday',
		'tuesday',
		'wednesday',
		'thursday',
		'friday',
		'saturday',
		'sunday',
	].map((day) => ({
		day,
		isOpen: true,
		slots: [{ start: '09:00', end: '21:00' }],
	})) as never
	const location = {
		timezone: NY,
		onlineHours: open,
		storeHours: open,
		specialHours: [],
		isActive: true,
		prepTime: 15,
		seasonClosure: { from: '2027-01-10', until: '2027-03-01' },
	}

	it('is closed for the season, with the date it is back', () => {
		const result = isLocationOpenForOrdering(
			location,
			at('2027-02-01T17:00:00Z'),
		)
		expect(result).toMatchObject({
			isOpen: false,
			status: 'closed',
			reason: 'Closed for the season',
			nextOpen: 'Back on 2027-03-01',
			seasonClosed: { resumesOn: '2027-03-01' },
		})
		expect(result.paused).toBeUndefined()
	})

	it('wins over a short "pause online orders"', () => {
		const result = isLocationOpenForOrdering(
			{ ...location, orderingPause: { until: null } },
			at('2027-02-01T17:00:00Z'),
		)
		expect(result.seasonClosed).toBeTruthy()
	})

	it('is open as before outside the pause', () => {
		expect(
			isLocationOpenForOrdering(location, at('2027-01-08T17:00:00Z')).isOpen,
		).toBe(true)
		expect(
			isLocationOpenForOrdering(location, at('2027-03-02T17:00:00Z')).isOpen,
		).toBe(true)
	})

	it('refuses an order scheduled for a date inside the pause', () => {
		const result = validateScheduledFor(
			{
				...location,
				scheduling: { scheduledOrdersEnabled: true, advanceOrderDays: 30 },
			} as never,
			'2027-02-01T18:00:00Z',
			at('2027-01-20T17:00:00Z'),
		)
		expect(result.ok).toBe(false)
	})

	it('the order context carries the closure and still parses without it', () => {
		const base = {
			id: 'loc',
			name: 'Beach',
			slug: 'beach',
			timezone: NY,
		}
		expect(publicLocationContextSchema.safeParse(base).success).toBe(true)
		const parsed = publicLocationContextSchema.safeParse({
			...base,
			seasonClosure: { from: '2027-01-10', until: null },
		})
		expect(parsed.success).toBe(true)
		expect(parsed.success && parsed.data.seasonClosure).toEqual({
			from: '2027-01-10',
			until: null,
		})
		expect(
			publicLocationContextSchema.safeParse({
				...base,
				seasonClosure: { from: 'tomorrow', until: null },
			}).success,
		).toBe(false)
	})
})
