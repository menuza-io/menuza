import { describe, expect, it } from 'vitest'
import {
	orderCallDecisionSchema,
	orderCallEventSchema,
	orderCallGatherAnswer,
	orderCallLanguageFor,
	orderCallPrompt,
	orderCallTwiml,
	readUnstartedOrderCall,
	spokenOrderNumber,
	toNanpE164,
	unstartedOrderCallSettingsSchema,
} from './order-calls.ts'

describe('the settings', () => {
	it('is off until set, and unreadable settings are off too', () => {
		expect(readUnstartedOrderCall(null)).toEqual({
			enabled: false,
			phone: null,
			waitMinutes: 5,
		})
		expect(readUnstartedOrderCall('{not json')).toMatchObject({
			enabled: false,
		})
		expect(
			readUnstartedOrderCall(
				'{"enabled":true,"phone":"+1555","waitMinutes":5}',
			),
		).toMatchObject({
			enabled: false,
		})
		expect(
			readUnstartedOrderCall(
				JSON.stringify({
					enabled: true,
					phone: '+14155550123',
					waitMinutes: 7,
				}),
			),
		).toEqual({ enabled: true, phone: '+14155550123', waitMinutes: 7 })
	})

	it('accepts a US or Canadian number and a wait of 1 to 60 minutes only', () => {
		const ok = { enabled: true, phone: '+14155550123', waitMinutes: 5 }
		expect(unstartedOrderCallSettingsSchema.safeParse(ok).success).toBe(true)
		expect(
			unstartedOrderCallSettingsSchema.safeParse({ ...ok, phone: null })
				.success,
		).toBe(true)
		for (const bad of [
			{ ...ok, phone: '+966512345678' },
			{ ...ok, phone: '+1555123456' },
			{ ...ok, waitMinutes: 0 },
			{ ...ok, waitMinutes: 61 },
			{ ...ok, waitMinutes: 2.5 },
		]) {
			expect(unstartedOrderCallSettingsSchema.safeParse(bad).success).toBe(
				false,
			)
		}
	})

	it('reads a typed number the way a person writes it', () => {
		expect(toNanpE164('(415) 555-0123')).toBe('+14155550123')
		expect(toNanpE164('+1 415 555 0123')).toBe('+14155550123')
		expect(toNanpE164('1-415-555-0123')).toBe('+14155550123')
		expect(toNanpE164('555-0123')).toBeNull()
		expect(toNanpE164('+966 5 1234 5678')).toBeNull()
		expect(toNanpE164(null)).toBeNull()
	})
})

describe('the call', () => {
	it('says the order number, the type and the time, and asks for a 1', () => {
		const prompt = orderCallPrompt({
			language: 'en',
			orderNumber: 'W-0042',
			fulfillment: 'pickup',
			timeText: '6:45 PM',
		})
		expect(prompt.message).toBe(
			'You have an online order waiting. Order number 42, pickup at 6:45 PM. Press 1 to confirm you have seen it.',
		)
		expect(
			orderCallPrompt({
				language: 'en',
				orderNumber: 'T1-0107',
				fulfillment: 'delivery',
				timeText: '7:10 PM',
			}).message,
		).toContain('Order number 107, delivery at 7:10 PM.')
	})

	it('speaks Arabic for an Arabic location', () => {
		const prompt = orderCallPrompt({
			language: 'ar',
			orderNumber: 'W-0042',
			fulfillment: 'pickup',
			timeText: '6:45 م',
		})
		expect(prompt.message).toMatch(/[؀-ۿ]/)
		expect(prompt.message).toContain('42')
		expect(prompt.message).toContain('6:45 م')
		expect(orderCallLanguageFor('ar')).toBe('ar')
		expect(orderCallLanguageFor('ar-SA')).toBe('ar')
		expect(orderCallLanguageFor('en')).toBe('en')
		expect(orderCallLanguageFor(null)).toBe('en')
	})

	it('speaks order numbers as the digits a person reads', () => {
		expect(spokenOrderNumber('W-0042')).toBe('42')
		expect(spokenOrderNumber('T1-0107')).toBe('107')
		expect(spokenOrderNumber('1')).toBe('1')
		expect(spokenOrderNumber('A-0000')).toBe('0')
	})

	it('is TwiML that repeats once when nobody presses a key, then hangs up', () => {
		const prompt = orderCallPrompt({
			language: 'en',
			orderNumber: 'W-0042',
			fulfillment: 'pickup',
			timeText: '6:45 PM',
		})
		const twiml = orderCallTwiml({
			prompt,
			language: 'en',
			gatherUrl:
				'https://tenant.example.test/webhooks/order-call/twilio/gather?ref=abc&x=1',
		})
		expect(twiml.match(/<Gather /g)).toHaveLength(2)
		expect(twiml.match(/Order number 42/g)).toHaveLength(2)
		expect(twiml).toContain('numDigits="1"')
		// The URL is escaped into the attribute.
		expect(twiml).toContain('ref=abc&amp;x=1')
		expect(twiml.endsWith('<Hangup/></Response>')).toBe(true)
	})

	it('says thanks after a 1 and plays it again after any other key', () => {
		const prompt = orderCallPrompt({
			language: 'en',
			orderNumber: 'W-0042',
			fulfillment: 'pickup',
			timeText: '6:45 PM',
		})
		const thanks = orderCallGatherAnswer({
			prompt,
			language: 'en',
			confirmed: true,
			gatherUrl: 'https://x.test/g',
		})
		expect(thanks).toContain('Your confirmation was recorded')
		expect(thanks).not.toContain('<Gather')
		const again = orderCallGatherAnswer({
			prompt,
			language: 'en',
			confirmed: false,
			gatherUrl: 'https://x.test/g',
		})
		expect(again).toContain('<Gather')
	})

	it('puts nothing a guest could be in the words: only the fields it is given', () => {
		const prompt = orderCallPrompt({
			language: 'en',
			orderNumber: 'W-0042',
			fulfillment: 'delivery',
			timeText: '6:45 PM',
		})
		const spoken = JSON.stringify(prompt)
		// The builder has no input for a name, number, address or item.
		expect(spoken).not.toMatch(/name|phone|address|item|@/i)
	})
})

describe('the wire contract', () => {
	const stillNew = {
		kind: 'order_still_new',
		orgId: 'org_1',
		locationId: 'loc_1',
		orderId: 'ord_1',
		orderNumber: 'W-0042',
		fulfillment: 'pickup',
		scheduledForMs: null,
		shouldHaveStartedAtMs: 1_796_000_000_000,
		attempt: 1,
		callRef: 'call_ref_00000001',
	}

	it('accepts the order-still-new event and the status event', () => {
		expect(orderCallEventSchema.safeParse(stillNew).success).toBe(true)
		expect(
			orderCallEventSchema.safeParse({
				kind: 'order_call_status',
				orgId: 'org_1',
				locationId: 'loc_1',
				orderId: 'ord_1',
				orderNumber: 'W-0042',
				attempt: 2,
				callRef: 'call_ref_00000001',
				status: 'confirmed',
				atMs: 1_796_000_100_000,
			}).success,
		).toBe(true)
	})

	it('refuses any guest field, in the event or in the answer', () => {
		for (const field of [
			'customerName',
			'contactPhone',
			'deliveryAddress',
			'items',
			'email',
			'notes',
		]) {
			expect(
				orderCallEventSchema.safeParse({ ...stillNew, [field]: 'x' }).success,
				field,
			).toBe(false)
		}
		expect(
			orderCallEventSchema.safeParse({ ...stillNew, attempt: 3 }).success,
		).toBe(false)
		expect(
			orderCallEventSchema.safeParse({ ...stillNew, orderNumber: 'W 0042' })
				.success,
		).toBe(false)
		expect(
			orderCallEventSchema.safeParse({ ...stillNew, callRef: 'short' }).success,
		).toBe(false)
		expect(
			orderCallDecisionSchema.safeParse({
				allowed: true,
				phone: '+14155550123',
				language: 'en',
			}).success,
		).toBe(true)
		expect(
			orderCallDecisionSchema.safeParse({ allowed: false, reason: 'paused' })
				.success,
		).toBe(true)
		expect(
			orderCallDecisionSchema.safeParse({
				allowed: true,
				phone: '+966512345678',
				language: 'en',
			}).success,
		).toBe(false)
		expect(
			orderCallDecisionSchema.safeParse({ allowed: false, reason: 'guest' })
				.success,
		).toBe(false)
	})
})
