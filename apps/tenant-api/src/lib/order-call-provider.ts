import { ENV } from 'varlock/env'
import { fetchNoRedirect } from './fetch-no-redirect.ts'
import { getNodeRegion } from './region.ts'
import { syncEnvFromProcess } from './secrets.ts'

/**
 * Places the phone call that says "an online order is waiting" (#258) through
 * the telephony provider this node already uses for texts and sign-in calls.
 * Twilio is configured on the US node only (`TWILIO_*`, never App, never KSA),
 * which is also where the call runs: no voice route exists in the kingdom yet.
 *
 * The call is a fixed recorded prompt with one keypress, so it is TwiML given to
 * the provider with the call: no agent, no model, nothing about a guest.
 *
 * In tests the provider is replaced (`setOrderCallProviderForTest`); on a
 * developer machine without Twilio keys the call is logged instead of placed
 * (never in production).
 */

export type PlaceOrderCall = {
	/** E.164, US or Canada. */
	to: string
	twiml: string
	/** The provider reports the call's progress here (signed, ids only). */
	statusCallbackUrl: string
}

export type PlaceOrderCallResult =
	| { ok: true; providerCallId: string; mock: boolean }
	| { ok: false; error: 'unavailable' | 'failed' }

export type OrderCallProvider = (
	input: PlaceOrderCall,
) => Promise<PlaceOrderCallResult>

let override: OrderCallProvider | null = null

/** Tests: replace the provider. Pass null to restore it. */
export function setOrderCallProviderForTest(
	provider: OrderCallProvider | null,
) {
	override = provider
}

export function orderCallsAvailableOnNode(): boolean {
	try {
		return getNodeRegion() === 'us'
	} catch {
		return false
	}
}

export async function placeOrderCall(
	input: PlaceOrderCall,
): Promise<PlaceOrderCallResult> {
	if (override) return override(input)
	if (!orderCallsAvailableOnNode()) return { ok: false, error: 'unavailable' }
	syncEnvFromProcess()
	const accountSid = ENV.TWILIO_ACCOUNT_SID
	const authToken = ENV.TWILIO_AUTH_TOKEN
	const from = ENV.TWILIO_FROM_NUMBER
	if (!accountSid || !authToken || !from) {
		if (ENV.NODE_ENV === 'production') {
			return { ok: false, error: 'unavailable' }
		}
		console.info(`[ORDER CALL MOCK] placed a call (${input.to.slice(0, 5)}…)`)
		return { ok: true, providerCallId: `mock-${Date.now()}`, mock: true }
	}
	try {
		const response = await fetchNoRedirect(
			`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Calls.json`,
			{
				method: 'POST',
				headers: {
					Authorization: `Basic ${btoa(`${accountSid}:${authToken}`)}`,
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body: new URLSearchParams({
					To: input.to,
					From: from,
					Twiml: input.twiml,
					StatusCallback: input.statusCallbackUrl,
					StatusCallbackMethod: 'POST',
					// Ringing and answered tell the App the call is live; completed ends it.
					StatusCallbackEvent: 'answered completed',
					Timeout: '25',
				}),
				signal: AbortSignal.timeout(10_000),
			},
		)
		if (!response.ok) return { ok: false, error: 'failed' }
		const body = (await response.json().catch(() => null)) as {
			sid?: unknown
		} | null
		const sid = typeof body?.sid === 'string' ? body.sid : null
		return sid
			? { ok: true, providerCallId: sid, mock: false }
			: { ok: false, error: 'failed' }
	} catch {
		return { ok: false, error: 'failed' }
	}
}
