import { db, eq, Organization } from '@repo/database'

function isValidTimeZone(zone: string) {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: zone })
		return true
	} catch {
		return false
	}
}

/**
 * The time zone the website is scheduled in (#180, #238): the organization's
 * staff time zone, else UTC. Times are stored in UTC and shown in this zone.
 */
export async function getSiteTimeZone(organizationId: string): Promise<string> {
	const [org] = await db
		.select({ staffingTimeZone: Organization.staffingTimeZone })
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	return org?.staffingTimeZone && isValidTimeZone(org.staffingTimeZone)
		? org.staffingTimeZone
		: 'UTC'
}
