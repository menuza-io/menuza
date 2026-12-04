import { describe, expect, it } from 'vitest'
import {
	birthdayDue,
	birthdayInYear,
	candidateBirthMonthDays,
	parseBirthMonthDay,
	toBirthMonthDay,
	validateBirthdayTriggerConfig,
} from './birthday.ts'

describe('validateBirthdayTriggerConfig', () => {
	const ok = (z: string) => z === 'UTC' || z === 'Asia/Riyadh'
	it('accepts defaults and valid values and keeps other keys', () => {
		expect(validateBirthdayTriggerConfig({}, ok)).toEqual({
			ok: true,
			config: {},
		})
		expect(
			validateBirthdayTriggerConfig(
				{ daysBefore: 0, timeZone: 'Asia/Riyadh', x: 1 },
				ok,
			),
		).toEqual({
			ok: true,
			config: { daysBefore: 0, timeZone: 'Asia/Riyadh', x: 1 },
		})
	})
	it('treats a cleared time zone as not set', () => {
		for (const blank of ['', '   ']) {
			expect(
				validateBirthdayTriggerConfig({ daysBefore: 3, timeZone: blank }, ok),
			).toEqual({ ok: true, config: { daysBefore: 3 } })
		}
	})
	it('refuses bad days and zones without echoing them', () => {
		for (const d of [-1, 61, 1.5, '7', null]) {
			expect(validateBirthdayTriggerConfig({ daysBefore: d }, ok)).toEqual({
				ok: false,
				error: 'invalid_days_before',
			})
		}
		expect(
			validateBirthdayTriggerConfig({ timeZone: 'Mars/Base' }, ok),
		).toEqual({ ok: false, error: 'invalid_time_zone' })
		expect(validateBirthdayTriggerConfig({ timeZone: 5 }, ok)).toEqual({
			ok: false,
			error: 'invalid_time_zone',
		})
	})
})

describe('birthday', () => {
	it('accepts real month-days only, including 29 February', () => {
		expect(parseBirthMonthDay('02-29')).toBe('02-29')
		expect(parseBirthMonthDay('12-31')).toBe('12-31')
		for (const bad of [
			'02-30',
			'13-01',
			'00-10',
			'1-1',
			'2000-01-01',
			'04-31',
			'',
			null,
			5,
		]) {
			expect(parseBirthMonthDay(bad)).toBeNull()
		}
		expect(toBirthMonthDay(3, 7)).toBe('03-07')
		expect(toBirthMonthDay(2, 31)).toBeNull()
	})

	it('catches up a missed zero-day lead the day after', () => {
		const input = (day: number, hour: number) => ({
			birthMonthDay: '03-10',
			daysBefore: 0,
			today: { year: 2027, month: 3, day },
			hour,
		})
		expect(birthdayDue(input(10, 10))).toEqual({ due: true, year: 2027 })
		expect(birthdayDue(input(11, 8))).toEqual({ due: true, year: 2027 })
		expect(birthdayDue(input(12, 8)).due).toBe(false)
	})

	it('catches up a missed 31 December zero-day lead on 1 January', () => {
		expect(
			birthdayDue({
				birthMonthDay: '12-31',
				daysBefore: 0,
				today: { year: 2028, month: 1, day: 1 },
				hour: 8,
			}),
		).toEqual({ due: true, year: 2027 })
	})

	it('prefilters the day after a zero-day birthday too', () => {
		// Local 11 March is still UTC 10 March in a far-west zone: 10 March is the
		// birthday of a zero-day lead missed yesterday, one day before the UTC date.
		expect(
			candidateBirthMonthDays({ year: 2027, month: 3, day: 11 }, 0),
		).toEqual(expect.arrayContaining(['03-09', '03-10', '03-11', '03-12']))
	})

	it('celebrates 29 February on 28 February in a non-leap year', () => {
		expect(birthdayInYear('02-29', 2027)).toEqual({ month: 2, day: 28 })
		expect(birthdayInYear('02-29', 2028)).toEqual({ month: 2, day: 29 })
	})

	it('is due N days before, from 10:00 local, and catches up the next day', () => {
		const base = { birthMonthDay: '03-10', daysBefore: 7 }
		const day = (month: number, d: number, hour: number) => ({
			...base,
			today: { year: 2027, month, day: d },
			hour,
		})
		expect(birthdayDue(day(3, 3, 9)).due).toBe(false)
		expect(birthdayDue(day(3, 3, 10))).toEqual({ due: true, year: 2027 })
		// The pass was down yesterday: still due today.
		expect(birthdayDue(day(3, 4, 3)).due).toBe(true)
		expect(birthdayDue(day(3, 5, 12)).due).toBe(false)
		expect(birthdayDue(day(3, 2, 12)).due).toBe(false)
	})

	it('a 29 February birthday fires for 28 February in a non-leap year, and across New Year', () => {
		expect(
			birthdayDue({
				birthMonthDay: '02-29',
				daysBefore: 7,
				today: { year: 2027, month: 2, day: 21 },
				hour: 11,
			}),
		).toEqual({ due: true, year: 2027 })
		expect(
			birthdayDue({
				birthMonthDay: '02-29',
				daysBefore: 7,
				today: { year: 2028, month: 2, day: 22 },
				hour: 11,
			}),
		).toEqual({ due: true, year: 2028 })
		expect(
			birthdayDue({
				birthMonthDay: '01-03',
				daysBefore: 7,
				today: { year: 2026, month: 12, day: 27 },
				hour: 10,
			}),
		).toEqual({ due: true, year: 2027 })
	})

	it('lists the month-days to prefilter on, with 02-29 beside 02-28', () => {
		const values = candidateBirthMonthDays({ year: 2027, month: 2, day: 21 }, 7)
		expect(values).toContain('02-28')
		expect(values).toContain('02-29')
		expect(values.length).toBeLessThanOrEqual(8)
	})
})
