function localParts(utcMs: number, timeZone: string) {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23',
	}).formatToParts(new Date(utcMs))
	const get = (type: Intl.DateTimeFormatPartTypes) =>
		Number(parts.find((p) => p.type === type)?.value ?? 0)
	const hour = get('hour')
	return {
		year: get('year'),
		month: get('month'),
		day: get('day'),
		hour: hour === 24 ? 0 : hour,
		minute: get('minute'),
		second: get('second'),
	}
}

function zonedLocalToUtc(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	timeZone: string,
): number {
	const targetUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0)
	let guess = targetUtc
	for (let i = 0; i < 3; i++) {
		const got = localParts(guess, timeZone)
		const gotUtc = Date.UTC(
			got.year,
			got.month - 1,
			got.day,
			got.hour,
			got.minute,
			got.second,
			0,
		)
		const diff = targetUtc - gotUtc
		if (diff === 0) break
		guess += diff
	}
	return guess
}

/**
 * Times for scheduled publishes and announcement windows (#180, #238): stored
 * in UTC, shown and entered in the site's time zone, so a daylight-saving
 * change never moves "Friday 18:00".
 */

/** "Fri, Jul 4, 18:00" (a date and time) in a time zone and language. */
export function formatSiteDateTime(
	isoOrMs: string | number | Date,
	timeZone: string,
	locale = 'en',
) {
	return new Intl.DateTimeFormat(locale, {
		timeZone,
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
	}).format(new Date(isoOrMs))
}

const pad = (value: number) => String(value).padStart(2, '0')

/** The `datetime-local` value (`YYYY-MM-DDTHH:mm`) showing an instant in a zone. */
export function toDateTimeInputValue(
	isoOrMs: string | number | Date,
	timeZone: string,
) {
	const p = localParts(new Date(isoOrMs).getTime(), timeZone)
	return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`
}

/**
 * The instant a wall-clock `datetime-local` value names in a zone, or null when
 * it is empty, malformed, or does not exist there (the hour skipped when the
 * clocks go forward).
 */
export function fromDateTimeInputValue(
	value: string | null | undefined,
	timeZone: string,
): Date | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/u.exec(
		value?.trim() ?? '',
	)
	if (!match) return null
	const [, year, month, day, hour, minute] = match.map(Number) as number[]
	const ms = zonedLocalToUtc(year!, month!, day!, hour!, minute!, timeZone)
	if (!Number.isFinite(ms)) return null
	// A wall time inside a skipped hour comes back shifted: refuse it.
	return toDateTimeInputValue(ms, timeZone) === value!.trim()
		? new Date(ms)
		: null
}
