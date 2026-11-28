import {
	type OrderCallLanguage,
	orderCallTestRequestSchema,
} from '@repo/common/order-calls'
import { Hono } from 'hono'
import { consentBaseUrl } from '../lib/email-consent.ts'
import { readCappedRequestText } from '../lib/http.ts'
import {
	isInboundProvider,
	mockSignature,
	twilioSignature,
} from '../lib/sms-inbound-provider.ts'
import { orderCallsAvailableOnNode } from '../lib/order-call-provider.ts'
import { findActiveOrganizationById } from '../lib/origin.ts'
import { orgMatchesNodeRegion } from '../lib/region.ts'
import {
	bearerMatches,
	getInternalCommandToken,
	syncEnvFromProcess,
	timingSafeEqualString,
} from '../lib/secrets.ts'
import {
	handleOrderCallGather,
	handleOrderCallStatus,
	placeOrderCallTest,
} from '../services/order-calls.ts'
import { ENV } from 'varlock/env'

/**
 * Where the telephony provider calls back about "an online order is waiting"
 * calls (#258), and the App's internal "Call me now" test.
 *
 * `POST /webhooks/order-call/:provider/gather` (a key was pressed) and
 * `/status` (the call moved on) check the provider's signature FIRST, over the
 * exact URL the call was configured with; nothing in the body or the query is
 * read before that. The organization and the call are named by opaque ids in
 * the query (`o`, `ref`), never a number or a name. The mock provider is
 * accepted only in an explicit local runtime.
 */
export const orderCallWebhookRoutes = new Hono()
/** App -> this node (INTERNAL_COMMAND_TOKEN). */
export const orderCallSystemRoutes = new Hono()

const MAX_BODY_BYTES = 16 * 1024
const ORG_ID = /^[A-Za-z0-9_-]{8,64}$/
const CALL_REF = /^(?:test-)?[A-Za-z0-9_-]{8,64}$/

function authToken(): string {
	syncEnvFromProcess()
	return (ENV.TWILIO_AUTH_TOKEN as string | undefined) ?? ''
}

async function readSignedForm(
	c: import('hono').Context,
	provider: string,
): Promise<
	| { ok: true; params: Record<string, string> }
	| { ok: false; response: Response }
> {
	if (!orderCallsAvailableOnNode() || !isInboundProvider(provider)) {
		return { ok: false, response: c.json({ error: 'not_found' }, 404) }
	}
	const rawBody = await readCappedRequestText(c.req.raw, MAX_BODY_BYTES)
	if (rawBody === null) {
		return { ok: false, response: c.json({ error: 'too_large' }, 413) }
	}
	const token = authToken()
	if (token.length < 8) {
		return { ok: false, response: c.json({ error: 'not_configured' }, 503) }
	}
	const params = Object.fromEntries(new URLSearchParams(rawBody)) as Record<
		string,
		string
	>
	// The exact URL the call was configured with: origin, path and query.
	const requestUrl = new URL(c.req.url)
	const origin = consentBaseUrl(requestUrl.origin) ?? requestUrl.origin
	const publicUrl = `${origin}${requestUrl.pathname}${requestUrl.search}`
	const presented =
		(provider === 'twilio'
			? c.req.header('X-Twilio-Signature')
			: c.req.header('X-Mock-Signature')) ?? ''
	const expected =
		provider === 'twilio'
			? twilioSignature(token, publicUrl, params)
			: mockSignature(token, rawBody)
	if (!presented || !timingSafeEqualString(presented, expected)) {
		return { ok: false, response: c.json({ error: 'forbidden' }, 401) }
	}
	return { ok: true, params }
}

function ids(c: import('hono').Context) {
	const orgId = c.req.query('o') ?? ''
	const callRef = c.req.query('ref') ?? ''
	const language: OrderCallLanguage = c.req.query('l') === 'ar' ? 'ar' : 'en'
	if (!ORG_ID.test(orgId) || !CALL_REF.test(callRef)) return null
	return { orgId, callRef, language }
}

function twiml(c: import('hono').Context, body: string) {
	return c.body(body, 200, { 'Content-Type': 'text/xml; charset=utf-8' })
}

orderCallWebhookRoutes.post('/:provider/gather', async (c) => {
	const verified = await readSignedForm(c, c.req.param('provider'))
	if (!verified.ok) return verified.response
	const known = ids(c)
	if (!known) return c.json({ error: 'bad_request' }, 400)
	const requestUrl = new URL(c.req.url)
	const origin = consentBaseUrl(requestUrl.origin) ?? requestUrl.origin
	const answer = await handleOrderCallGather({
		...known,
		digits: (verified.params.Digits ?? '').slice(0, 2),
		gatherUrl: `${origin}${requestUrl.pathname}${requestUrl.search}`,
	})
	return twiml(c, answer)
})

orderCallWebhookRoutes.post('/:provider/status', async (c) => {
	const verified = await readSignedForm(c, c.req.param('provider'))
	if (!verified.ok) return verified.response
	const known = ids(c)
	if (!known) return c.json({ error: 'bad_request' }, 400)
	await handleOrderCallStatus({
		...known,
		callStatus: (verified.params.CallStatus ?? '').slice(0, 20),
		gatherUrl: '',
	})
	// The provider only needs to hear that it was received.
	return c.body(null, 204)
})

orderCallSystemRoutes.post('/test', async (c) => {
	if (
		!bearerMatches(c.req.header('Authorization'), getInternalCommandToken(), 16)
	) {
		return c.json({ error: 'Unauthorized' }, 401)
	}
	const parsed = orderCallTestRequestSchema.safeParse(
		await c.req.json().catch(() => null),
	)
	if (!parsed.success) return c.json({ error: 'invalid_request' }, 400)
	const organization = await findActiveOrganizationById(parsed.data.orgId)
	if (!organization || !orgMatchesNodeRegion(organization.dataRegion)) {
		return c.json(
			{ error: 'Organization is not available in this region' },
			404,
		)
	}
	if (!orderCallsAvailableOnNode()) {
		return c.json({ error: 'unsupported_region' }, 409)
	}
	const placed = await placeOrderCallTest({
		orgId: parsed.data.orgId,
		phone: parsed.data.phone,
		language: parsed.data.language,
		callRef: parsed.data.callRef,
	})
	return placed.ok
		? c.json({ ok: true })
		: c.json(
				{ error: placed.error },
				placed.error === 'unavailable' ? 503 : 502,
			)
})
