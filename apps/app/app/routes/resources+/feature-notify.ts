import { type ActionFunctionArgs } from 'react-router'
import { z } from 'zod'
import { notifyFeatureRequesters } from '#app/utils/features/notify.server.ts'
import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import { notifyLabsWithdrawn } from '#app/utils/labs/withdraw.server.ts'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

const bodySchema = z.discriminatedUnion('intent', [
	z.object({
		intent: z.literal('requesters_ready'),
		featureKey: z.string().min(1).max(80),
		/** Limits the run to one organization (Admin just turned the flag on for it). */
		organizationId: z.string().min(1).max(64).nullish(),
	}),
	z.object({
		intent: z.literal('labs_withdrawn'),
		flagKey: z.string().min(1).max(80),
		organizationIds: z.array(z.string().min(1).max(64)).max(1000),
	}),
])

/**
 * `POST /resources/feature-notify` (#323, #322; internal command token), for
 * Admin: tell the organizations that asked for a feature that it is open, or
 * tell the organizations a withdrawn Labs preview was turned off for. Ids and
 * counts only in and out; the notices carry a title, never a person.
 */
export async function action({ request }: ActionFunctionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	try {
		await requireInternalCommandAuth(request)
	} catch (error) {
		if (error instanceof Response && error.status === 401) return error
		throw error
	}
	const parsed = bodySchema.safeParse(await request.json().catch(() => null))
	if (!parsed.success) {
		return Response.json(
			{ error: 'invalid_request' },
			{ status: 400, headers: NO_STORE },
		)
	}
	const body = parsed.data
	const result =
		body.intent === 'requesters_ready'
			? await notifyFeatureRequesters({
					featureKey: body.featureKey,
					organizationId: body.organizationId ?? null,
				})
			: await notifyLabsWithdrawn({
					flagKey: body.flagKey,
					organizationIds: body.organizationIds,
				})
	return Response.json(result, { headers: NO_STORE })
}
