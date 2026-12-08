import { isDateInSeasonClosure, locationLocalClock } from '@repo/opening-hours'
import { type Context } from 'hono'
import { json } from './http.ts'
import { getReservationsContext } from './reservations-context.ts'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * A location paused for the season is read only for reservations (#128):
 * nothing can be booked, moved or seated there while the pause lasts, and its
 * data is kept. Applied by `rsvGuard` to every write that names a location (in
 * the path, the query or the JSON body). Reads context from the cached
 * non-PII reservations context and fails open when it is not available, like
 * the location hours do. Returns the 409 to answer with, or null.
 */
export async function refuseWriteAtPausedLocation(
	c: Context,
	orgId: string,
	pathAndQueryLocationId: string | undefined,
	now: Date = new Date(),
): Promise<Response | null> {
	if (SAFE_METHODS.has(c.req.method.toUpperCase())) return null
	const candidates = new Set<string>()
	if (pathAndQueryLocationId) candidates.add(pathAndQueryLocationId)
	const contentType = c.req.header('content-type') ?? ''
	if (contentType.includes('application/json')) {
		try {
			const body = (await c.req.raw.clone().json()) as { locationId?: unknown }
			if (typeof body?.locationId === 'string' && body.locationId.trim()) {
				candidates.add(body.locationId.trim())
			}
		} catch {
			// An unreadable body is the route's own 400, not ours.
		}
	}
	if (candidates.size === 0) return null
	let context
	try {
		context = await getReservationsContext(orgId)
	} catch {
		return null
	}
	for (const id of candidates) {
		const facts = context?.locations.find((location) => location.id === id)
		if (!facts?.seasonClosure) continue
		const today = locationLocalClock(now.getTime(), facts.timeZone).date
		if (isDateInSeasonClosure(facts.seasonClosure, today)) {
			return json(
				{
					error: 'location_paused',
					message: 'This location is closed for the season and is read only.',
				},
				409,
			)
		}
	}
	return null
}
