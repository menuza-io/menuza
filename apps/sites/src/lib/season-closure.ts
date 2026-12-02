import { isDateInSeasonClosure, locationLocalClock } from '@repo/opening-hours'

/**
 * Season pause on the public site (#128): a location closed for the season
 * says so and when it reopens, and offers no ordering or booking. The closure
 * rides in the public menu payload as local dates, so a copy kept past the
 * resume date stops closing by itself.
 */
export type SeasonClosureView = { resumesOn: string | null }

export function seasonClosureView(
	location:
		| {
				timezone?: string | null
				seasonClosure?: { from: string; until: string | null } | null
		  }
		| null
		| undefined,
	now: Date = new Date(),
): SeasonClosureView | null {
	const closure = location?.seasonClosure
	if (!closure) return null
	const date = locationLocalClock(
		now.getTime(),
		location?.timezone || 'UTC',
	).date
	return isDateInSeasonClosure(closure, date)
		? { resumesOn: closure.until }
		: null
}

/** `2027-03-01` as a calendar date in the guest's language (no time zone shift). */
export function formatResumeDate(resumesOn: string, locale: string): string {
	const [y = 1970, m = 1, d = 1] = resumesOn.split('-').map(Number)
	try {
		return new Intl.DateTimeFormat(locale, {
			dateStyle: 'long',
			timeZone: 'UTC',
		}).format(new Date(Date.UTC(y, m - 1, d)))
	} catch {
		return resumesOn
	}
}
