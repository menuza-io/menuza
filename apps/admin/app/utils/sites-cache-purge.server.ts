import { ENV } from 'varlock/env'

/**
 * What App should purge from the public site KV cache: one organization's
 * cached site data. See App's `routes/resources+/sites.cache-purge.ts`.
 */
export type SiteCachePurgeTarget = { organizationId: string }

/**
 * Asks App to purge public site KV cache. Fire-and-forget: callers must not
 * fail their own work when App is down or misconfigured.
 */
export function requestSiteCachePurge(target: SiteCachePurgeTarget) {
	void purgeViaApp(target).catch((error) => {
		console.error(
			'Failed to request site cache purge for',
			describe(target),
			error instanceof Error ? error.message : 'unknown error',
		)
	})
}

function describe(target: SiteCachePurgeTarget) {
	return `organization ${target.organizationId}`
}

async function purgeViaApp(target: SiteCachePurgeTarget) {
	const base = ENV.APP_URL?.replace(/\/$/, '')
	const token = ENV.INTERNAL_COMMAND_TOKEN
	if (!base || !token) {
		console.error(
			'Skipping site cache purge: APP_URL or INTERNAL_COMMAND_TOKEN is not set.',
		)
		return
	}
	const response = await fetch(`${base}/resources/sites/cache-purge`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify(target),
		signal: AbortSignal.timeout(15_000),
	})
	if (!response.ok) {
		console.error(
			'Site cache purge request failed for',
			describe(target),
			response.status,
		)
	}
}
