import { describe, expect, it } from 'vitest'
import {
	dailyCapFor,
	detectHourCapBreaches,
	type HourCaps,
	NO_HOUR_CAPS,
	NO_PERSON_HOUR_LIMITS,
	weeklyCapFor,
} from './hour-caps.ts'
import { businessDayStartMs } from './tz.ts'

const TZ = 'UTC'
const H = 60 * 60_000

function shift(
	id: string,
	date: string,
	startHour: number,
	hours: number,
	brk = 0,
) {
	const start = businessDayStartMs(date, TZ, 0) + startHour * H
	return {
		id,
		startsAt: start,
		endsAt: start + hours * H,
		unpaidBreakMinutes: brk,
	}
}

const CAPS: HourCaps = { dailyMinutes: 480, weeklyMinutes: 2880 }

const base = {
	timeZone: TZ,
	weekStartsOn: 6,
	workdayStartMinute: 0,
	caps: CAPS,
	person: NO_PERSON_HOUR_LIMITS,
}

const DAY = '2026-06-02'

describe('detectHourCapBreaches', () => {
	it('warns on a 9th paid hour in a day', () => {
		const eight = shift('a', DAY, 8, 8)
		expect(detectHourCapBreaches({ ...base, shifts: [eight] })).toEqual([])
		const ninth = shift('b', DAY, 17, 1)
		expect(detectHourCapBreaches({ ...base, shifts: [eight, ninth] })).toEqual([
			{
				kind: 'daily',
				shiftId: 'b',
				date: DAY,
				capMinutes: 480,
				scheduledMinutes: 540,
			},
		])
	})

	it('does not count an unpaid break', () => {
		const long = shift('a', DAY, 8, 9, 60)
		expect(detectHourCapBreaches({ ...base, shifts: [long] })).toEqual([])
	})

	it('warns when a week passes its cap, from the shift that crosses it', () => {
		const days = [
			'2026-05-30',
			'2026-05-31',
			'2026-06-01',
			'2026-06-02',
			'2026-06-03',
			'2026-06-04',
		]
		const shifts = days.map((d, i) => shift(`s${i}`, d, 8, 8)) // 6 x 8 = 48
		expect(detectHourCapBreaches({ ...base, shifts })).toEqual([])
		const extra = shift('over', '2026-06-05', 8, 1)
		const out = detectHourCapBreaches({ ...base, shifts: [...shifts, extra] })
		expect(out).toEqual([
			expect.objectContaining({
				kind: 'weekly',
				shiftId: 'over',
				capMinutes: 2880,
			}),
		])
	})

	it('lets a person override the caps (a part-timer or a minor)', () => {
		const person = { dailyMinutes: 240, weeklyMinutes: 1200 }
		const out = detectHourCapBreaches({
			...base,
			person,
			shifts: [shift('a', DAY, 9, 5)],
		})
		expect(out).toEqual([
			expect.objectContaining({ kind: 'daily', capMinutes: 240 }),
		])
	})

	it('reports nothing with no caps, and only the shifts asked about', () => {
		const shifts = [shift('a', DAY, 8, 8), shift('b', DAY, 17, 4)]
		expect(
			detectHourCapBreaches({ ...base, caps: NO_HOUR_CAPS, shifts }),
		).toEqual([])
		expect(
			detectHourCapBreaches({ ...base, shifts, only: new Set(['a']) }),
		).toEqual([])
		expect(dailyCapFor(NO_HOUR_CAPS, NO_PERSON_HOUR_LIMITS)).toBeNull()
		expect(weeklyCapFor(NO_HOUR_CAPS, NO_PERSON_HOUR_LIMITS)).toBeNull()
		expect(weeklyCapFor(CAPS, { dailyMinutes: null, weeklyMinutes: 600 })).toBe(
			600,
		)
	})

	it('reports a breach on another shift when a touching shift is in the day', () => {
		// The cover (06:00-10:00) is earlier than the person's own 08:00-16:00
		// shift, so the later shift is the one that crosses the cap.
		const cover = shift('cover', DAY, 6, 4)
		const own = shift('own', DAY, 8, 8)
		const shifts = [cover, own]
		expect(
			detectHourCapBreaches({ ...base, shifts, only: new Set(['cover']) }),
		).toEqual([])
		expect(
			detectHourCapBreaches({ ...base, shifts, touching: new Set(['cover']) }),
		).toEqual([expect.objectContaining({ kind: 'daily', shiftId: 'own' })])
		// A different day is not touched.
		expect(
			detectHourCapBreaches({
				...base,
				shifts: [...shifts, shift('later', '2026-06-03', 9, 2)],
				touching: new Set(['later']),
			}),
		).toEqual([])
	})

	it('dates each shift in its own time zone', () => {
		// 23:00 UTC is already the next day in Auckland, so these two shifts are
		// on different days there and on the same day in UTC.
		const start = businessDayStartMs(DAY, 'UTC', 0) + 23 * H
		const a = {
			id: 'a',
			startsAt: start,
			endsAt: start + 5 * H,
			unpaidBreakMinutes: 0,
		}
		const b = { ...a, id: 'b', startsAt: start - 6 * H, endsAt: start - H }
		const same = detectHourCapBreaches({ ...base, shifts: [a, b] })
		expect(same.map((x) => x.kind)).toEqual(['daily'])
		const split = detectHourCapBreaches({
			...base,
			shifts: [{ ...a, timeZone: 'Pacific/Auckland' }, b],
		})
		expect(split).toEqual([])
	})
})
