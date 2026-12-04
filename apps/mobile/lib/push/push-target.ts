/** The payload the App attaches to a push: `{ kind, url, notificationId }`. */
export interface PushPayload {
	kind?: string
	url?: string
	notificationId?: string
}

// The screens this app has. A push `url` is a web path in most cases (for
// example a note), which has no mobile screen: those just open the app.
const MOBILE_ROUTES = /^\/(organizations|settings(\/(profile|security))?)\/?$/

/** The in-app route a push opens, or null when there is no safe mobile screen. */
export function pushTargetPath(data: unknown): string | null {
	const url = (data as PushPayload | null | undefined)?.url
	if (typeof url !== 'string' || url.length > 200) return null
	return MOBILE_ROUTES.test(url) ? url : null
}
