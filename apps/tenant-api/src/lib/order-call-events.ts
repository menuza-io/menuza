import {
	ORDER_CALL_EVENTS_PATH,
	type OrderCallDecision,
	type OrderCallEvent,
	orderCallDecisionSchema,
	orderCallEventSchema,
} from '@repo/common/order-calls'
import { ENV } from 'varlock/env'
import { fetchApp } from './app-service.ts'
import { getInternalCommandToken, syncEnvFromProcess } from './secrets.ts'

/**
 * Tells the App about an unstarted-order call (#258): an order is still New, or
 * a call moved on. The event is ids, an order number, an order type, a status
 * and times, validated against a strict schema before it leaves, so a guest's
 * name, number, address or items cannot cross into the control plane. The App
 * answers an "order still New" event with the number to ring or a reason not to.
 */

export type OrderCallEventOutcome =
	| { status: 'delivered'; decision: OrderCallDecision | null }
	/** The App cannot take it now; try again later. */
	| { status: 'retry'; code: string }
	/** The App will never take it (bad request, unknown organization). */
	| { status: 'rejected'; code: string }

const RETRYABLE = new Set([401, 408, 425, 429, 500, 502, 503, 504])

function appUrl(): string {
	syncEnvFromProcess()
	return (ENV.APP_URL || (ENV as { BASE_URL?: string }).BASE_URL || '').replace(
		/\/$/,
		'',
	)
}

export async function postOrderCallEvent(
	event: OrderCallEvent,
): Promise<OrderCallEventOutcome> {
	const parsed = orderCallEventSchema.safeParse(event)
	if (!parsed.success) return { status: 'rejected', code: 'invalid_event' }
	const base = appUrl()
	const token = getInternalCommandToken()
	if (!base || token.length < 16)
		return { status: 'retry', code: 'not_configured' }
	try {
		const response = await fetchApp(`${base}${ORDER_CALL_EVENTS_PATH}`, {
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
				Authorization: `Bearer ${token}`,
			},
			body: JSON.stringify(parsed.data),
			signal: AbortSignal.timeout(8_000),
		})
		if (!response.ok) {
			void response.body?.cancel().catch(() => undefined)
			return {
				status: RETRYABLE.has(response.status) ? 'retry' : 'rejected',
				code: `http_${response.status}`,
			}
		}
		if (parsed.data.kind !== 'order_still_new') {
			void response.body?.cancel().catch(() => undefined)
			return { status: 'delivered', decision: null }
		}
		const decision = orderCallDecisionSchema.safeParse(
			await response.json().catch(() => null),
		)
		return decision.success
			? { status: 'delivered', decision: decision.data }
			: { status: 'rejected', code: 'invalid_decision' }
	} catch {
		return { status: 'retry', code: 'network_error' }
	}
}
