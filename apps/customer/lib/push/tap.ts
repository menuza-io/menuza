import { type SiteAddress } from '../support/site-address'
import { type PushTapData } from './notifications'

/**
 * Mirrors `customerPushPathSchema` in `@repo/common/push` (this app imports no
 * workspace package): a site path, never an absolute address.
 */
const SITE_PATH = /^\/(?!\/)[^\s\\]{0,299}$/

export type PushTapDestination =
	/** A screen of this app. */
	| { kind: 'screen'; pathname: string }
	/** A page of the customer's own site, opened in the browser. */
	| { kind: 'web'; url: string }
	| { kind: 'none' }

/** Site paths the app shows as a screen; everything else opens on the site. */
const APP_SCREENS: ReadonlyArray<{ prefix: string; pathname: string }> = [
	{ prefix: '/profile', pathname: '/profile' },
]

/** The site's origin, or null when the build is not bound to an https origin. */
export function siteBaseUrl(
	address: Pick<SiteAddress, 'origin' | 'host'>,
): string | null {
	if (address.origin) return address.origin.replace(/\/+$/, '')
	return null
}

function matchesPrefix(path: string, prefix: string): boolean {
	const bare = path.split(/[?#]/, 1)[0] ?? path
	return bare === prefix || bare.startsWith(`${prefix}/`)
}

/**
 * Where a tapped push goes. The payload carries a site path (`/profile`). A
 * path the app has a screen for opens that screen; any other path opens that
 * page of the customer's own site. The destination is built from the site this
 * app is bound to, never from the payload, so a push cannot lead to another
 * host. A payload with no (or an invalid) path opens the app where it is.
 */
export function destinationForPush(
	data: PushTapData,
	site: Pick<SiteAddress, 'origin' | 'host'>,
): PushTapDestination {
	if (!data.url) return { kind: 'none' }
	if (!SITE_PATH.test(data.url)) {
		return { kind: 'none' }
	}
	const screen = APP_SCREENS.find((entry) =>
		matchesPrefix(data.url!, entry.prefix),
	)
	if (screen) return { kind: 'screen', pathname: screen.pathname }
	const base = siteBaseUrl(site)
	return base ? { kind: 'web', url: `${base}${data.url}` } : { kind: 'none' }
}
