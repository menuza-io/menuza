import { z } from 'zod'

/**
 * "Call us if an order is not started" (#258). Pure rules shared by the region
 * (which finds the orders and places the call), the App (which owns the
 * settings, the policy and the call log) and the settings screen.
 *
 * Nothing about a guest is ever part of this: the call says an order number, an
 * order type and a time, and every event carries ids, that number, a status and
 * times. The schemas below are strict, so a guest's name, number, address or
 * items cannot be added to one by mistake.
 */

export const UNSTARTED_CALL_FLAG = 'orders.unstarted_call'

/** Minutes after the order should have been started that the phone rings. */
export const UNSTARTED_CALL_DEFAULT_WAIT_MINUTES = 5
export const UNSTARTED_CALL_MIN_WAIT_MINUTES = 1
export const UNSTARTED_CALL_MAX_WAIT_MINUTES = 60
/** One retry, this long after the first call ended without a press. */
export const UNSTARTED_CALL_RETRY_MINUTES = 3
export const UNSTARTED_CALL_MAX_ATTEMPTS = 2
/** Calls one location may place in an hour, whatever the number of orders. */
export const UNSTARTED_CALL_HOURLY_CAP = 6
/** Calls go out inside opening hours widened by this much on each side. */
export const UNSTARTED_CALL_HOURS_MARGIN_MS = 30 * 60_000
/** "Call me now": tests the owner can start per location per hour. */
export const UNSTARTED_CALL_TESTS_PER_HOUR = 3

/** `POST` from the region: an order is still New, may it be called about? */
export const ORDER_CALL_EVENTS_PATH = '/resources/orders/call-events'

/** US and Canadian numbers only: the voice route is US-only until an in-kingdom one exists. */
export const NANP_E164 = /^\+1[2-9]\d{2}[2-9]\d{6}$/

export const unstartedOrderCallSettingsSchema = z.object({
	enabled: z.boolean(),
	/** The number to ring; null: the location's own phone. */
	phone: z
		.string()
		.trim()
		.regex(NANP_E164, 'Use a US or Canadian number, like +15551234567')
		.nullable(),
	waitMinutes: z
		.number()
		.int()
		.min(UNSTARTED_CALL_MIN_WAIT_MINUTES)
		.max(UNSTARTED_CALL_MAX_WAIT_MINUTES),
})
export type UnstartedOrderCallSettings = z.infer<
	typeof unstartedOrderCallSettingsSchema
>

export const DEFAULT_UNSTARTED_ORDER_CALL: UnstartedOrderCallSettings = {
	enabled: false,
	phone: null,
	waitMinutes: UNSTARTED_CALL_DEFAULT_WAIT_MINUTES,
}

/** The stored column value as settings; anything unreadable is "off". */
export function readUnstartedOrderCall(
	raw: string | null | undefined,
): UnstartedOrderCallSettings {
	if (!raw) return DEFAULT_UNSTARTED_ORDER_CALL
	try {
		const parsed = unstartedOrderCallSettingsSchema.safeParse(JSON.parse(raw))
		return parsed.success ? parsed.data : DEFAULT_UNSTARTED_ORDER_CALL
	} catch {
		return DEFAULT_UNSTARTED_ORDER_CALL
	}
}

/** `+1 (415) 555-0100` or `415-555-0100` as a US or Canadian E.164 number, or null. */
export function toNanpE164(value: string | null | undefined): string | null {
	if (!value) return null
	const digits = value.replace(/\D/g, '')
	const national =
		digits.length === 11 && digits.startsWith('1')
			? digits.slice(1)
			: digits.length === 10
				? digits
				: null
	if (!national) return null
	const e164 = `+1${national}`
	return NANP_E164.test(e164) ? e164 : null
}

// ---------------------------------------------------------------------------
// The call
// ---------------------------------------------------------------------------

export const ORDER_CALL_LANGUAGES = ['en', 'ar'] as const
export type OrderCallLanguage = (typeof ORDER_CALL_LANGUAGES)[number]

/** The language of the call: the location's site language, English unless it is Arabic. */
export function orderCallLanguageFor(
	siteLocale: string | null | undefined,
): OrderCallLanguage {
	return siteLocale?.toLowerCase().startsWith('ar') ? 'ar' : 'en'
}

/** `W-0042` and `T1-0042` are spoken as `42`: the part after the last dash, without leading zeros. */
export function spokenOrderNumber(orderNumber: string): string {
	const tail =
		orderNumber
			.split(/[-#\s]/)
			.filter(Boolean)
			.at(-1) ?? orderNumber
	const digits = tail.replace(/\D/g, '')
	return digits ? String(Number(digits)) : tail
}

export type OrderCallFulfillment = 'pickup' | 'delivery'

export type OrderCallPrompt = {
	/** What the call says first, and again once if nobody presses a key. */
	message: string
	/** After a press of 1. */
	thanks: string
	/** When nobody pressed anything, twice. */
	goodbye: string
}

/**
 * The fixed words of the call, in the location's language: the order number,
 * the order type and the time, and "press 1". No name, number, address or item.
 * `timeText` is the time already formatted in the location's own time zone.
 */
export function orderCallPrompt(input: {
	language: OrderCallLanguage
	orderNumber: string
	fulfillment: OrderCallFulfillment
	timeText: string
}): OrderCallPrompt {
	const number = spokenOrderNumber(input.orderNumber)
	if (input.language === 'ar') {
		const type = input.fulfillment === 'delivery' ? 'توصيل' : 'استلام'
		return {
			message: `لديك طلب عبر الإنترنت ينتظر. الطلب رقم ${number}، ${type} في ${input.timeText}. اضغط 1 لتأكيد أنك رأيته.`,
			thanks: 'شكرًا لك. تم تسجيل التأكيد. يرجى فتح الطلب على الشاشة.',
			goodbye: 'وداعًا.',
		}
	}
	const type = input.fulfillment === 'delivery' ? 'delivery' : 'pickup'
	return {
		message: `You have an online order waiting. Order number ${number}, ${type} at ${input.timeText}. Press 1 to confirm you have seen it.`,
		thanks:
			'Thank you. Your confirmation was recorded. Please open the order on the screen.',
		goodbye: 'Goodbye.',
	}
}

function escapeXml(value: string) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;')
}

const SAY_ATTRIBUTES: Record<OrderCallLanguage, string> = {
	en: 'language="en-US"',
	ar: 'voice="Polly.Zeina" language="arb"',
}

/**
 * The call as TwiML: the message, then "press 1"; if no key is pressed the same
 * message once more; then goodbye. A press posts `Digits` to `gatherUrl`.
 */
export function orderCallTwiml(input: {
	prompt: OrderCallPrompt
	language: OrderCallLanguage
	gatherUrl: string
}): string {
	const say = (text: string) =>
		`<Say ${SAY_ATTRIBUTES[input.language]}>${escapeXml(text)}</Say>`
	const gather = (text: string) =>
		`<Gather input="dtmf" numDigits="1" timeout="6" action="${escapeXml(input.gatherUrl)}" method="POST">${say(text)}</Gather>`
	return `<?xml version="1.0" encoding="UTF-8"?><Response>${gather(input.prompt.message)}${gather(input.prompt.message)}${say(input.prompt.goodbye)}<Hangup/></Response>`
}

/** What the caller hears after pressing a key: thanks for 1, the message again otherwise. */
export function orderCallGatherAnswer(input: {
	prompt: OrderCallPrompt
	language: OrderCallLanguage
	confirmed: boolean
	gatherUrl: string
}): string {
	if (input.confirmed) {
		return `<?xml version="1.0" encoding="UTF-8"?><Response><Say ${SAY_ATTRIBUTES[input.language]}>${escapeXml(input.prompt.thanks)}</Say><Hangup/></Response>`
	}
	return orderCallTwiml(input)
}

// ---------------------------------------------------------------------------
// The wire contract: region -> App (`POST /resources/orders/call-events`)
// ---------------------------------------------------------------------------

export const ORDER_CALL_STATUSES = [
	'requested',
	'answered',
	'confirmed',
	'unanswered',
	'failed',
] as const
export type OrderCallStatus = (typeof ORDER_CALL_STATUSES)[number]

const orgId = z.string().min(1).max(64)
const locationId = z.string().min(1).max(100)
const orderId = z.string().min(1).max(128)
const callRef = z
	.string()
	.min(8)
	.max(64)
	.regex(/^[A-Za-z0-9_-]+$/)
/** An order number as the region issues it. No spaces. */
const orderNumber = z
	.string()
	.min(1)
	.max(40)
	.regex(/^[A-Za-z0-9_.#-]+$/)

/**
 * An online order is still New past its wait: may the App call about it? The
 * App answers (`orderCallDecisionSchema`) with the number to ring or a reason.
 * Ids, an order number, an order type and times: nothing else.
 */
export const orderStillNewEventSchema = z.strictObject({
	kind: z.literal('order_still_new'),
	orgId,
	locationId,
	orderId,
	orderNumber,
	fulfillment: z.enum(['pickup', 'delivery']),
	/** The time the guest asked for (epoch ms), null for as soon as possible. */
	scheduledForMs: z.number().int().positive().nullable(),
	/** When the order should have been started (epoch ms). */
	shouldHaveStartedAtMs: z.number().int().positive(),
	attempt: z.number().int().min(1).max(UNSTARTED_CALL_MAX_ATTEMPTS),
	callRef,
})

/** The call moved on: answered, a key pressed, nobody answered, or it failed. */
export const orderCallStatusEventSchema = z.strictObject({
	kind: z.literal('order_call_status'),
	orgId,
	locationId,
	orderId,
	orderNumber,
	attempt: z.number().int().min(1).max(UNSTARTED_CALL_MAX_ATTEMPTS),
	callRef,
	status: z.enum(ORDER_CALL_STATUSES),
	atMs: z.number().int().positive(),
	/** Both calls went unanswered and the order is still New. */
	finalUnanswered: z.boolean().default(false),
})

export const orderCallEventSchema = z.discriminatedUnion('kind', [
	orderStillNewEventSchema,
	orderCallStatusEventSchema,
])
export type OrderCallEvent = z.infer<typeof orderCallEventSchema>
export type OrderStillNewEvent = z.infer<typeof orderStillNewEventSchema>
export type OrderCallStatusEvent = z.infer<typeof orderCallStatusEventSchema>

export const ORDER_CALL_SKIP_REASONS = [
	'disabled',
	'paused',
	'outside_hours',
	'capped',
	'no_number',
	'unsupported_region',
] as const

/** The App's answer to `order_still_new`. */
export const orderCallDecisionSchema = z.discriminatedUnion('allowed', [
	z.strictObject({
		allowed: z.literal(true),
		/** The number to ring, E.164. */
		phone: z.string().regex(NANP_E164),
		language: z.enum(ORDER_CALL_LANGUAGES),
	}),
	z.strictObject({
		allowed: z.literal(false),
		reason: z.enum(ORDER_CALL_SKIP_REASONS),
	}),
])
export type OrderCallDecision = z.infer<typeof orderCallDecisionSchema>

/** The region's "Call me now" request: the owner's own number, a sample order. */
export const orderCallTestRequestSchema = z.strictObject({
	orgId,
	locationId,
	phone: z.string().regex(NANP_E164),
	language: z.enum(ORDER_CALL_LANGUAGES),
	callRef,
})
export type OrderCallTestRequest = z.infer<typeof orderCallTestRequestSchema>

/** The sample the test call speaks: a real call says the same kind of thing. */
export const ORDER_CALL_TEST_ORDER = {
	orderNumber: 'W-0042',
	fulfillment: 'pickup' as const,
	hour: 18,
	minute: 45,
}
