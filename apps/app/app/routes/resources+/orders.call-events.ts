import {
	orderCallEventSchema,
	orderCallDecisionSchema,
} from '@repo/common/order-calls'
import { type ActionFunctionArgs } from 'react-router'
import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import {
	decideOrderCall,
	reserveOrderCall,
	recordOrderCallStatus,
} from '#app/utils/orders/unstarted-call.server.ts'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * `POST /resources/orders/call-events`: where the region tells the App about an
 * online order left New past its wait, and about how the call went (#258).
 *
 * - `order_still_new`: may the region call about it? The answer is the number
 *   to ring and the language, or a reason ("not now": paused, closed, capped,
 *   off). The App owns the setting, the number and the policy.
 * - `order_call_status`: answered, confirmed, unanswered or failed.
 *
 * Strict schemas: an order number, ids, a kind, a status and times, so no guest
 * name, number, address or items can be in an event. Internal token only.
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
	const parsed = orderCallEventSchema.safeParse(
		await request.json().catch(() => null),
	)
	if (!parsed.success) {
		return Response.json(
			{
				error: 'invalid_request',
				issues: parsed.error.issues.slice(0, 10).map((issue) => ({
					path: issue.path.join('.'),
					code: issue.code,
				})),
			},
			{ status: 400, headers: NO_STORE },
		)
	}
	const event = parsed.data
	if (event.kind === 'order_still_new') {
		// Fail closed: a decision that cannot be built or a slot that cannot be
		// taken is "not now", never a call.
		const parsedDecision = orderCallDecisionSchema.safeParse(
			await decideOrderCall(event),
		)
		const decision = parsedDecision.success
			? parsedDecision.data
			: ({ allowed: false, reason: 'disabled' } as const)
		if (decision.allowed) {
			const reserved = await reserveOrderCall(event).catch((error: unknown) => {
				console.error(
					'Order call reservation failed',
					error instanceof Error ? error.message : String(error),
				)
				return null
			})
			if (reserved !== true) {
				return Response.json(
					{
						allowed: false,
						reason: reserved === false ? 'capped' : 'disabled',
					},
					{ headers: NO_STORE },
				)
			}
		}
		return Response.json(decision, { headers: NO_STORE })
	}
	const recorded = await recordOrderCallStatus(event)
	return Response.json({ ok: true, recorded }, { headers: NO_STORE })
}
