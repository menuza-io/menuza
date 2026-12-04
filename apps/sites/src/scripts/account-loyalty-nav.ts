import { getAccessToken } from '~/lib/client-auth'
import { loadWallet } from '~/lib/loyalty-wallet'

/**
 * The Rewards link is hidden until the signed-in customer's region confirms
 * loyalty is on for this organization (the flag lives in the control plane, so
 * Sites cannot know it at render time and must not guess). A failure of any
 * kind leaves the link hidden. The answer (a boolean, nothing personal) is kept
 * in `sessionStorage` for a few minutes so each account page does not probe
 * again.
 */
const CACHE_KEY = 'loyalty_nav'
const CACHE_MS = 5 * 60 * 1000

function readCached(now: number): boolean | null {
	try {
		const raw = sessionStorage.getItem(CACHE_KEY)
		if (!raw) return null
		const parsed = JSON.parse(raw) as { enabled?: unknown; at?: unknown }
		if (
			typeof parsed.enabled === 'boolean' &&
			typeof parsed.at === 'number' &&
			now - parsed.at < CACHE_MS
		) {
			return parsed.enabled
		}
	} catch {
		// Storage unavailable or corrupt: probe instead.
	}
	return null
}

function writeCached(enabled: boolean, now: number) {
	try {
		sessionStorage.setItem(CACHE_KEY, JSON.stringify({ enabled, at: now }))
	} catch {
		// Private mode: no cache.
	}
}

export async function revealRewardsNav() {
	const item = document.querySelector<HTMLElement>('[data-loyalty-nav]')
	if (!item || !item.hidden || !getAccessToken()) return
	const now = Date.now()
	const cached = readCached(now)
	if (cached !== null) {
		item.hidden = !cached
		return
	}
	try {
		const result = await loadWallet()
		if (result.kind === 'ok') {
			item.hidden = false
			writeCached(true, now)
		} else if (result.kind === 'unavailable' && result.status === 404) {
			// Only a confirmed flag-off is cached; a 503 may pass in seconds.
			writeCached(false, now)
		}
	} catch {
		// Offline, or no node for this region: keep it hidden.
	}
}

if (typeof document !== 'undefined') void revealRewardsNav()
