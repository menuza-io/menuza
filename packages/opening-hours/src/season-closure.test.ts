import { describe, expect, it } from 'vitest'
import {
	buildOnlineLocationHours,
	isDateInSeasonClosure,
	isLocationOpenAt,
	locationOpenIntervals,
	onlineAvailabilityAt,
	parseSeasonClosure,
} from './index.ts'

const week = [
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
}))
const zone = 'America/New_York'
// Noon in New York on these dates.
const at = (date: string) => new Date(`${date}T17:00:00Z`).getTime()

describe('season closure in the hours engine (#128)', () => {
	const closure = { from: '2027-01-10', until: '2027-03-01' }

	it('reads a closure and ignores a malformed one', () => {
		expect(parseSeasonClosure(closure)).toEqual(closure)
		expect(parseSeasonClosure({ from: '2027-01-10', until: null })).toEqual({
			from: '2027-01-10',
			until: null,
		})
		for (const bad of [
			null,
			'x',
			{},
			{ from: 'soon' },
			{ from: '2027-01-10', until: '2027-01-01' },
			{ from: '2027-01-10', until: 'later' },
		]) {
			expect(parseSeasonClosure(bad)).toBeNull()
		}
	})

	it('closes every date from the start up to, not including, the day it reopens', () => {
		expect(isDateInSeasonClosure(closure, '2027-01-09')).toBe(false)
		expect(isDateInSeasonClosure(closure, '2027-01-10')).toBe(true)
		expect(isDateInSeasonClosure(closure, '2027-02-28')).toBe(true)
		expect(isDateInSeasonClosure(closure, '2027-03-01')).toBe(false)
		expect(
			isDateInSeasonClosure({ from: '2027-01-10', until: null }, '2030-01-01'),
		).toBe(true)
		expect(isDateInSeasonClosure(null, '2027-01-10')).toBe(false)
	})

	it('a closed date is never open, whatever the weekly hours say', () => {
		const hours = buildOnlineLocationHours({
			timeZone: zone,
			storeHours: week,
			onlineHours: week,
			seasonClosure: closure,
		})
		expect(isLocationOpenAt(hours, at('2027-01-08'), 'online').open).toBe(true)
		const closed = isLocationOpenAt(hours, at('2027-01-20'), 'online')
		expect(closed).toMatchObject({ open: false, reason: 'season_closed' })
		expect(isLocationOpenAt(hours, at('2027-03-01'), 'online').open).toBe(true)
	})

	it('online availability names the season as the reason', () => {
		const result = onlineAvailabilityAt(
			{
				timeZone: zone,
				storeHours: week,
				onlineHours: week,
				seasonClosure: closure,
			},
			at('2027-02-01'),
		)
		expect(result).toMatchObject({
			open: false,
			reason: 'season_closed',
			messageKey: 'closed_season',
		})
	})

	it('scheduling intervals skip the closure and resume on the reopening day', () => {
		const hours = buildOnlineLocationHours({
			timeZone: zone,
			storeHours: week,
			onlineHours: week,
			seasonClosure: closure,
		})
		const intervals = locationOpenIntervals(
			hours,
			'2027-02-27',
			'2027-03-02',
			'online',
		)!
		const days = intervals.map((i) =>
			new Date(i.startMs).toISOString().slice(0, 10),
		)
		expect(days.some((d) => d === '2027-02-28' || d === '2027-02-27')).toBe(
			false,
		)
		expect(days.some((d) => d >= '2027-03-01')).toBe(true)
	})

	it('an overnight tail does not leak into a closed date', () => {
		const overnight = week.map((d) => ({
			...d,
			slots: [
				{ start: '00:00', end: '02:00' },
				{ start: '18:00', end: '23:59' },
			],
		}))
		const hours = buildOnlineLocationHours({
			timeZone: zone,
			storeHours: overnight,
			onlineHours: overnight,
			seasonClosure: { from: '2027-01-10', until: '2027-03-01' },
		})
		// 01:00 on the 10th is in the closure.
		expect(
			isLocationOpenAt(
				hours,
				new Date('2027-01-10T06:00:00Z').getTime(),
				'online',
			).open,
		).toBe(false)
	})

	it('no closure leaves everything as it was', () => {
		const hours = buildOnlineLocationHours({
			timeZone: zone,
			storeHours: week,
			onlineHours: week,
		})
		expect(hours.seasonClosure).toBeNull()
		expect(isLocationOpenAt(hours, at('2027-02-01'), 'online').open).toBe(true)
	})
})
