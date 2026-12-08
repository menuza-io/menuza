import { describe, expect, it } from 'vitest'
import { formatResumeDate, seasonClosureView } from './season-closure.ts'

const closure = { from: '2027-01-10', until: '2027-03-01' }
const noon = (date: string) => new Date(`${date}T17:00:00Z`)

describe('closed for the season on the public site (#128)', () => {
	it('is closed inside the pause and says when it reopens', () => {
		expect(
			seasonClosureView(
				{ timezone: 'America/New_York', seasonClosure: closure },
				noon('2027-02-01'),
			),
		).toEqual({ resumesOn: '2027-03-01' })
	})

	it('is open before the pause and from the day it reopens, without a visit from the job', () => {
		const location = { timezone: 'America/New_York', seasonClosure: closure }
		expect(seasonClosureView(location, noon('2027-01-09'))).toBeNull()
		expect(seasonClosureView(location, noon('2027-03-01'))).toBeNull()
	})

	it('an open-ended pause has no date', () => {
		expect(
			seasonClosureView(
				{ timezone: 'UTC', seasonClosure: { from: '2027-01-10', until: null } },
				noon('2027-06-01'),
			),
		).toEqual({ resumesOn: null })
	})

	it('no closure, no location: nothing', () => {
		expect(
			seasonClosureView({ timezone: 'UTC' }, noon('2027-02-01')),
		).toBeNull()
		expect(seasonClosureView(null)).toBeNull()
	})

	it('uses the location’s own calendar date', () => {
		// 03:00 UTC on 2027-01-10 is still the 9th in New York.
		expect(
			seasonClosureView(
				{ timezone: 'America/New_York', seasonClosure: closure },
				new Date('2027-01-10T03:00:00Z'),
			),
		).toBeNull()
	})

	it('formats the date in the guest’s language', () => {
		expect(formatResumeDate('2027-03-01', 'en')).toBe('March 1, 2027')
		expect(formatResumeDate('2027-03-01', 'fr')).toBe('1 mars 2027')
	})
})
