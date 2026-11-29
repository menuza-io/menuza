import {
	isHostRoute,
	reservationsRouteKey,
} from '#app/utils/reservations/shell-routes.ts'

/**
 * The date, service and area controls belong to the day views only (Today,
 * List, Timeline, Floor, Calendar, Overview). Guests, Reports, Waitlist,
 * Experiences and Settings do not read the `date` search param, so no date
 * control is shown there. The location is the app-wide switcher's (#226), not a control here. There is no made-up
 * Service control: the day views build theirs from the location's services.
 */
export function reservationsHeaderShowsDate(
	pathname: string,
	orgSlug: string,
): boolean {
	return isHostRoute(reservationsRouteKey(pathname, orgSlug))
}
