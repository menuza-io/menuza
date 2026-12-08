import { postToApp } from '#app/utils/app-service.server.ts'

/** The App's limit on ids in one `labs_withdrawn` request. */
const NOTIFY_BATCH = 1000

export type NotifyAnswer =
	| { status: 'unavailable' }
	| {
			status: 'answered'
			notified: number
			stillClosed?: number
			nobodyToTell?: number
	  }

/**
 * Asks the App to tell the organizations that asked for a feature that it is
 * open (#323): one email and one in-app notice each, once. The App owns the
 * sending and the once-only claim; Admin only asks with the internal token.
 * `organizationId` limits it to one organization.
 */
export async function notifyFeatureRequesters(
	featureKey: string,
	organizationId?: string | null,
): Promise<NotifyAnswer> {
	return callApp({
		intent: 'requesters_ready',
		featureKey,
		organizationId: organizationId ?? null,
	})
}

/** Asks the App to tell the owners a Labs preview was withdrawn (#322). */
export async function notifyLabsWithdrawn(
	flagKey: string,
	organizationIds: readonly string[],
): Promise<NotifyAnswer> {
	if (organizationIds.length === 0) return { status: 'answered', notified: 0 }
	// The App takes at most NOTIFY_BATCH ids a request; every batch is tried,
	// so one failing batch does not hide the others. The notices are keyed per
	// organization, so repeating the call tells nobody twice.
	let notified = 0
	let failed = false
	for (let i = 0; i < organizationIds.length; i += NOTIFY_BATCH) {
		const answer = await callApp({
			intent: 'labs_withdrawn',
			flagKey,
			organizationIds: organizationIds.slice(i, i + NOTIFY_BATCH),
		})
		if (answer.status === 'answered') notified += answer.notified
		else failed = true
	}
	return failed ? { status: 'unavailable' } : { status: 'answered', notified }
}

async function callApp(body: Record<string, unknown>): Promise<NotifyAnswer> {
	const result = await postToApp('/resources/feature-notify', body, {
		timeoutMs: 20_000,
	})
	if (result.status !== 'answered' || !result.response.ok) {
		return { status: 'unavailable' }
	}
	const json = (await result.response.json().catch(() => null)) as {
		notified?: unknown
		stillClosed?: unknown
		nobodyToTell?: unknown
	} | null
	if (!json || typeof json.notified !== 'number')
		return { status: 'unavailable' }
	return {
		status: 'answered',
		notified: json.notified,
		stillClosed:
			typeof json.stillClosed === 'number' ? json.stillClosed : undefined,
		nobodyToTell:
			typeof json.nobodyToTell === 'number' ? json.nobodyToTell : undefined,
	}
}
