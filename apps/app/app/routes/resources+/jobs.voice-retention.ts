import { db, eq, Organization, PhoneAgent } from '@repo/database'
import { ENV } from 'varlock/env'

import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import { isLearningEnabled } from '#app/utils/phone-agent/learning.server.ts'
import {
	checkPhoneUsage,
	listOrganizationsWithUsageGuards,
} from '#app/utils/phone-agent/usage.server.ts'
import { resolveRegionalTenantApiUrls } from '#app/utils/tenant-api.server.ts'

import { type Route } from './+types/jobs.voice-retention.ts'

type VoicePurgeResult = {
	recordingsDeleted: number
	recordingsPending: number
	recordingsFailed: number
	transcriptsCleared: number
	requestsCleared: number
	followUpsResolved: number
	recordingsDeferred: number
	handoffsDeleted: number
}

const EMPTY_RESULT: VoicePurgeResult = {
	recordingsDeleted: 0,
	recordingsPending: 0,
	recordingsFailed: 0,
	transcriptsCleared: 0,
	requestsCleared: 0,
	followUpsResolved: 0,
	recordingsDeferred: 0,
	handoffsDeleted: 0,
}

/** Organizations purged in parallel; batches run one after another. */
export const VOICE_PURGE_BATCH_SIZE = 10
const VOICE_PURGE_TIMEOUT_MS = 30_000

type PurgeTarget = { id: string; dataRegion: string }

async function purgeOrganization(
	organization: PurgeTarget,
	token: string,
): Promise<VoicePurgeResult> {
	const { tenantApiUrl } = resolveRegionalTenantApiUrls(organization.dataRegion)
	const response = await fetch(`${tenantApiUrl}/api/voice/retention/purge`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			orgId: organization.id,
			dataRegion: organization.dataRegion,
		}),
		signal: AbortSignal.timeout(VOICE_PURGE_TIMEOUT_MS),
	})
	if (!response.ok) {
		throw new Error(`Voice purge failed with ${response.status}`)
	}
	const body = (await response.json()) as Partial<VoicePurgeResult>
	return {
		recordingsDeleted: body.recordingsDeleted ?? 0,
		recordingsPending: body.recordingsPending ?? 0,
		recordingsFailed: body.recordingsFailed ?? 0,
		transcriptsCleared: body.transcriptsCleared ?? 0,
		requestsCleared: body.requestsCleared ?? 0,
		followUpsResolved: body.followUpsResolved ?? 0,
		recordingsDeferred: body.recordingsDeferred ?? 0,
		handoffsDeleted: body.handoffsDeleted ?? 0,
	}
}

const LEARNING_TIMEOUT_MS = 60_000

/**
 * Asks the region to draft this week's training suggestions (#200). Only
 * organizations with the `phone_agent.learning` flag on and transcripts kept
 * are asked; the region reads the transcripts, so none leave it, and answers
 * with a status word and counts. A node without an in-region model drafts
 * nothing.
 */
async function draftSuggestions(
	organization: PurgeTarget,
	token: string,
): Promise<'drafted' | 'skipped'> {
	if (!(await isLearningEnabled(organization.id))) return 'skipped'
	const { tenantApiUrl } = resolveRegionalTenantApiUrls(organization.dataRegion)
	const response = await fetch(`${tenantApiUrl}/api/voice/learning/run`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			orgId: organization.id,
			dataRegion: organization.dataRegion,
		}),
		signal: AbortSignal.timeout(LEARNING_TIMEOUT_MS),
	})
	if (!response.ok)
		throw new Error(`Learning run failed with ${response.status}`)
	const body = (await response.json()) as { status?: string }
	return body.status === 'drafted' ? 'drafted' : 'skipped'
}

/**
 * Daily: each regional tenant-api deletes expired call recordings and clears
 * caller data past its retention. Only counts come back to App; no caller
 * data leaves the region.
 *
 * Every organization that has (or had) a phone agent and still has a tenant
 * database is purged, including inactive ones: their recordings still expire.
 */
export async function action({ request }: Route.ActionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	await requireInternalCommandAuth(request)

	const organizations = await db
		.select({ id: Organization.id, dataRegion: Organization.dataRegion })
		.from(Organization)
		.innerJoin(PhoneAgent, eq(PhoneAgent.organizationId, Organization.id))
		.where(eq(Organization.hasProvisionedDb, true))
		.orderBy(Organization.id)
	const token = ENV.INTERNAL_COMMAND_TOKEN

	const totals = { ...EMPTY_RESULT }
	let failed = 0
	for (
		let start = 0;
		start < organizations.length;
		start += VOICE_PURGE_BATCH_SIZE
	) {
		const batch = organizations.slice(start, start + VOICE_PURGE_BATCH_SIZE)
		const results = await Promise.allSettled(
			batch.map((organization) => purgeOrganization(organization, token)),
		)
		for (const [index, result] of results.entries()) {
			if (result.status === 'rejected') {
				failed++
				console.error('Voice retention purge failed', {
					organizationId: batch[index]!.id,
					error:
						result.reason instanceof Error
							? result.reason.message
							: String(result.reason),
				})
				continue
			}
			for (const key of Object.keys(totals) as Array<keyof VoicePurgeResult>) {
				totals[key] += result.value[key]
			}
		}
	}

	// The weekly training suggestions ride on this daily slot: it already visits
	// every organization with a phone agent. A failure here never fails the purge.
	let learningDrafted = 0
	let learningFailed = 0
	for (
		let start = 0;
		start < organizations.length;
		start += VOICE_PURGE_BATCH_SIZE
	) {
		const batch = organizations.slice(start, start + VOICE_PURGE_BATCH_SIZE)
		const results = await Promise.allSettled(
			batch.map((organization) => draftSuggestions(organization, token)),
		)
		for (const [index, result] of results.entries()) {
			if (result.status === 'fulfilled') {
				if (result.value === 'drafted') learningDrafted++
				continue
			}
			learningFailed++
			console.error('Phone agent learning run failed', {
				organizationId: batch[index]!.id,
				error:
					result.reason instanceof Error
						? result.reason.message
						: String(result.reason),
			})
		}
	}

	// Organizations that asked for a spending alert or a cap (#308) are checked
	// here too, so the alert fires even on a month with no calls to prompt it.
	let usageChecked = 0
	try {
		const guarded = await listOrganizationsWithUsageGuards()
		for (const organization of guarded) {
			await checkPhoneUsage(organization, { force: true })
			usageChecked++
		}
	} catch (error) {
		console.error('Phone usage check failed', {
			error: error instanceof Error ? error.message : String(error),
		})
	}

	return Response.json(
		{
			success: failed === 0 && totals.recordingsFailed === 0,
			...totals,
			failed,
			organizations: organizations.length,
			learningDrafted,
			learningFailed,
			usageChecked,
		},
		{ status: failed === 0 ? 200 : 502 },
	)
}
