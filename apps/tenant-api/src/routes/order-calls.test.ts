import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type OrdersAlertSettings } from '@repo/common/operator-alerts'
import {
	ORDER_CALL_TEST_ORDER,
	orderCallEventSchema,
	UNSTARTED_CALL_HOURLY_CAP,
} from '@repo/common/order-calls'
import {
	destroyTenantDb,
	getTenantDb,
	orderCallAttempts,
	provisionTenantDb,
	restaurantOrders,
} from '@repo/tenant-db'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearOrdersAlertSettingsCache } from '../lib/orders-alerts.ts'
import {
	type PlaceOrderCall,
	setOrderCallProviderForTest,
} from '../lib/order-call-provider.ts'
import { findActiveOrganizationById } from '../lib/origin.ts'
import { twilioSignature } from '../lib/sms-inbound-provider.ts'
import { insertOrder } from '../services/loyalty-test-fixture.ts'
import {
	listOrderPhoneCalls,
	runUnstartedCallTickForOrg,
	unansweredCallCounts,
} from '../services/order-calls.ts'
import { orderCallSystemRoutes, orderCallWebhookRoutes } from './order-calls.ts'

/**
 * "Call us if an order is not started" (#258), region side: when an order is
 * called about, what the call and its events say, and how the signed callbacks
 * move it along. The App and the telephony provider are the two boundaries
 * replaced; the database, the tick and the webhook routes are real.
 */

vi.mock('../lib/origin.ts', () => ({
	findActiveOrganizationById: vi.fn(),
	resolveOrganizationForBrowserAuth: vi.fn(),
	resolvePublishedOrganization: vi.fn(async () => null),
}))

const ORG = 'org_calls_alpha'
const OTHER = 'org_calls_bravo'
const LOC = 'loc-1'
const NOW = Date.UTC(2026, 10, 21, 18, 0, 0)
const MIN = 60_000
const TWILIO_TOKEN = 'twilio-auth-token-for-tests-123456'
const INTERNAL_TOKEN = 'test-internal-token-very-long-12345'
const TENANT_URL = 'https://tenant-us.example.test'

const GUEST = [
	'Layla Hassan',
	'+14155550199',
	'layla@example.com',
	'12 Olive Street',
	'Falafel wrap',
]

const settingsFor = (waitMinutes = 5, enabled = true): OrdersAlertSettings => ({
	enabled: false,
	locations: [
		{
			id: LOC,
			waitingMinutes: 10,
			openIntervals: null,
			largeOrder: null,
			unstartedCall: enabled ? { waitMinutes } : null,
		},
	],
})

describe('unstarted order calls (region)', () => {
	let directory: string
	let app: Hono
	let settings: OrdersAlertSettings | null
	let decision: Record<string, unknown>
	let appStatus: number
	const events: Array<Record<string, unknown>> = []
	const placed: PlaceOrderCall[] = []
	let placeFails = false

	async function waiting(
		minutesAgo: number,
		overrides: Partial<typeof restaurantOrders.$inferInsert> = {},
	) {
		return insertOrder(ORG, {
			status: 'accepted',
			paymentMethod: 'handoff',
			paymentStatus: 'unpaid',
			locationId: LOC,
			contactName: 'Layla Hassan',
			contactPhone: '+14155550199',
			contactEmail: 'layla@example.com',
			deliveryAddress: '12 Olive Street',
			locationTimezone: 'America/New_York',
			createdAt: new Date(NOW - minutesAgo * MIN),
			paidAt: null,
			completedAt: null,
			...overrides,
		})
	}

	const tick = async (now = NOW) => {
		vi.setSystemTime(now)
		return runUnstartedCallTickForOrg(ORG, { now, db: await getTenantDb(ORG) })
	}

	const attemptsFor = async (orderId: string) => {
		const db = await getTenantDb(ORG)
		return db
			.select()
			.from(orderCallAttempts)
			.where(eq(orderCallAttempts.orderId, orderId))
			.orderBy(orderCallAttempts.attempt)
	}

	function webhookUrl(
		kind: 'gather' | 'status',
		ref: string,
		options: { org?: string; lang?: string } = {},
	) {
		const query = new URLSearchParams({
			o: options.org ?? ORG,
			ref,
			l: options.lang ?? 'en',
		}).toString()
		return `/webhooks/order-call/twilio/${kind}?${query}`
	}

	async function webhook(
		kind: 'gather' | 'status',
		ref: string,
		params: Record<string, string>,
		options: {
			signature?: string | null
			provider?: string
			lang?: string
		} = {},
	) {
		const url = webhookUrl(kind, ref, { lang: options.lang })
		const body = new URLSearchParams(params).toString()
		const signature =
			options.signature === undefined
				? twilioSignature(TWILIO_TOKEN, `${TENANT_URL}${url}`, params)
				: options.signature
		const provider = options.provider ?? 'twilio'
		return app.request(url.replace('/twilio/', `/${provider}/`), {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				...(signature ? { 'X-Twilio-Signature': signature } : {}),
			},
			body,
		})
	}

	const calledRef = async (orderId: string, attempt = 1) =>
		(await attemptsFor(orderId))[attempt - 1]!.callRef

	beforeEach(async () => {
		// The provider's callbacks stamp the time they arrive: keep it on the clock
		// the tick is given.
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(NOW)
		directory = fs.mkdtempSync(path.join(os.tmpdir(), 'order-calls-'))
		vi.stubEnv('TENANT_DB_DIR', directory)
		vi.stubEnv('DATA_REGION', 'us')
		vi.stubEnv('APP_URL', 'https://app.example.test')
		vi.stubEnv('TENANT_API_URL', TENANT_URL)
		vi.stubEnv('INTERNAL_COMMAND_TOKEN', INTERNAL_TOKEN)
		vi.stubEnv('TWILIO_AUTH_TOKEN', TWILIO_TOKEN)
		vi.stubEnv('AUTH_HMAC_SECRET', 'test-hmac-secret-123456789')
		events.length = 0
		placed.length = 0
		placeFails = false
		settings = settingsFor()
		decision = { allowed: true, phone: '+14155550123', language: 'en' }
		appStatus = 200
		clearOrdersAlertSettingsCache()
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (String(url).includes('/resources/orders/alert-settings')) {
					return settings
						? Response.json(settings)
						: new Response('down', { status: 503 })
				}
				if (String(url).includes('/resources/orders/call-events')) {
					const body = JSON.parse(String(init?.body)) as Record<string, unknown>
					events.push(body)
					if (appStatus !== 200)
						return new Response('no', { status: appStatus })
					return body.kind === 'order_still_new'
						? Response.json(decision)
						: Response.json({ ok: true })
				}
				return new Response('down', { status: 503 })
			}),
		)
		setOrderCallProviderForTest(async (input) => {
			if (placeFails) return { ok: false, error: 'failed' }
			placed.push(input)
			return { ok: true, providerCallId: `CA${placed.length}`, mock: false }
		})
		vi.mocked(findActiveOrganizationById).mockImplementation(async (id) =>
			id === ORG || id === OTHER
				? ({
						id,
						slug: id,
						customDomain: null,
						hasProvisionedDb: true,
						dataRegion: 'us',
					} as never)
				: null,
		)
		await provisionTenantDb(ORG)
		await provisionTenantDb(OTHER)
		app = new Hono()
		app.route('/webhooks/order-call', orderCallWebhookRoutes)
		app.route('/api/order-calls', orderCallSystemRoutes)
	})

	afterEach(async () => {
		vi.useRealTimers()
		setOrderCallProviderForTest(null)
		try {
			await destroyTenantDb(ORG)
			await destroyTenantDb(OTHER)
		} finally {
			fs.rmSync(directory, { recursive: true, force: true })
			vi.unstubAllEnvs()
			vi.unstubAllGlobals()
			vi.clearAllMocks()
		}
	})

	describe('when an order is called about', () => {
		it('rings once for an order left New past the wait, saying its number, type and time', async () => {
			const id = await waiting(6)
			const result = await tick()
			expect(result.called).toBe(1)
			expect(placed).toHaveLength(1)
			expect(placed[0]!.to).toBe('+14155550123')
			const twiml = placed[0]!.twiml
			// The order number, the order type and the time (the placed time + the 6 minutes ago,
			// in the location's zone) and "press 1".
			expect(twiml).toMatch(
				/Order number \d+, pickup at \d{1,2}:\d{2} (AM|PM)\./,
			)
			expect(twiml).toContain('Press 1 to confirm you have seen it')
			const [attempt] = await attemptsFor(id)
			expect(attempt).toMatchObject({
				attempt: 1,
				status: 'requested',
				providerCallId: 'CA1',
			})
			// It is the App that was asked first, with ids and a number only.
			const [asked] = events
			expect(asked).toMatchObject({
				kind: 'order_still_new',
				orgId: ORG,
				locationId: LOC,
				orderId: id,
				attempt: 1,
				fulfillment: 'pickup',
			})
			expect(orderCallEventSchema.safeParse(asked).success).toBe(true)
			// Another pass does not call again.
			await tick(NOW + MIN)
			expect(placed).toHaveLength(1)
		})

		it('waits for the wait: an order under it is not called and the tick says when to come back', async () => {
			await waiting(3)
			const result = await tick()
			expect(placed).toHaveLength(0)
			expect(events).toHaveLength(0)
			expect(result.nextDueAt).toBe(NOW + 2 * MIN)
			// Two minutes later it crosses the line.
			expect((await tick(NOW + 2 * MIN)).called).toBe(1)
		})

		it('counts a paid online order from when it was paid', async () => {
			await waiting(60, {
				paymentMethod: 'online',
				paymentStatus: 'paid',
				paidAt: new Date(NOW - 2 * MIN),
			})
			expect((await tick()).called).toBe(0)
			expect((await tick(NOW + 3 * MIN)).called).toBe(1)
		})

		it('counts a scheduled order from its kitchen fire time, not from when it was placed', async () => {
			// The kitchen fires 30 minutes ahead of the time the guest asked for (the
			// default): a lunch for 18:20 starts at 17:50.
			await waiting(600, {
				scheduledFor: new Date(NOW + 20 * MIN),
				createdAt: new Date(NOW - 600 * MIN),
			})
			// Placed ten hours ago, but it only had to start 10 minutes ago, and the
			// wait is 5 minutes: it is due now. Placed-time counting would have rung
			// ten hours ago.
			expect((await tick()).called).toBe(1)
		})

		it('never calls about an order that is not New: accepted, cancelled, ready, a table round', async () => {
			await waiting(30, { status: 'preparing' })
			await waiting(30, { status: 'ready' })
			await waiting(30, { status: 'cancelled' })
			await waiting(30, { status: 'completed' })
			await waiting(30, { fulfillment: 'dine_in', tableId: 'table-1' })
			expect((await tick()).called).toBe(0)
			expect(placed).toHaveLength(0)
			expect(events).toHaveLength(0)
		})

		it('does not call about an order accepted while the App was being asked', async () => {
			const id = await waiting(10)
			const db = await getTenantDb(ORG)
			const original = globalThis.fetch
			vi.stubGlobal(
				'fetch',
				vi.fn(async (url: string, init?: RequestInit) => {
					if (String(url).includes('/resources/orders/call-events')) {
						// Staff accept it while the App thinks.
						await db
							.update(restaurantOrders)
							.set({ status: 'preparing' })
							.where(eq(restaurantOrders.id, id))
					}
					return original(url, init)
				}),
			)
			const result = await tick()
			expect(result.called).toBe(0)
			expect(placed).toHaveLength(0)
			expect(await attemptsFor(id)).toHaveLength(0)
		})

		it('asks again later when the App says not now (paused, closed, capped) and calls when it says yes', async () => {
			const id = await waiting(10)
			decision = { allowed: false, reason: 'paused' }
			expect((await tick()).deferred).toBe(1)
			expect(placed).toHaveLength(0)
			expect((await attemptsFor(id))[0]).toMatchObject({ status: 'deferred' })
			// Not asked again straight away.
			await tick(NOW + MIN)
			expect(
				events.filter((event) => event.kind === 'order_still_new'),
			).toHaveLength(1)
			// Five minutes on, the location is open again.
			decision = { allowed: true, phone: '+14155550123', language: 'en' }
			const later = await tick(NOW + 5 * MIN)
			expect(later.called).toBe(1)
			expect(placed).toHaveLength(1)
			expect((await attemptsFor(id))[0]).toMatchObject({
				attempt: 1,
				status: 'requested',
			})
		})

		it('does nothing when the App cannot be reached, or the call is off for the location', async () => {
			await waiting(10)
			settings = null
			const down = await tick()
			expect(down.called).toBe(0)
			expect(down.nextDueAt).toBe(NOW + 2 * MIN)
			clearOrdersAlertSettingsCache()
			settings = settingsFor(5, false)
			expect((await tick()).called).toBe(0)
			clearOrdersAlertSettingsCache()
			settings = settingsFor()
			appStatus = 503
			const refused = await tick()
			expect(refused.called).toBe(0)
			// The claim was given back: nothing is half-recorded.
			expect(
				await (await getTenantDb(ORG)).select().from(orderCallAttempts),
			).toHaveLength(0)
			appStatus = 200
			expect((await tick(NOW + 3 * MIN)).called).toBe(1)
		})

		it('never calls from the kingdom: a KSA node has no voice route', async () => {
			vi.stubEnv('DATA_REGION', 'ksa')
			await waiting(10)
			const result = await tick()
			expect(result.called).toBe(0)
			expect(placed).toHaveLength(0)
			expect(events).toHaveLength(0)
		})

		it('keeps a location to its hourly cap, and rings the rest in the next hour', async () => {
			for (let index = 0; index < UNSTARTED_CALL_HOURLY_CAP + 3; index++) {
				await waiting(10 + index)
			}
			const first = await tick()
			expect(first.called).toBe(UNSTARTED_CALL_HOURLY_CAP)
			expect(placed).toHaveLength(UNSTARTED_CALL_HOURLY_CAP)
			await tick(NOW + 30 * MIN)
			expect(placed).toHaveLength(UNSTARTED_CALL_HOURLY_CAP)
			await tick(NOW + 61 * MIN)
			expect(placed.length).toBeGreaterThan(UNSTARTED_CALL_HOURLY_CAP)
		})
	})

	describe('no answer: one retry, then the order is flagged', () => {
		it('rings once more three minutes after the first call ended, and never a third time', async () => {
			const id = await waiting(10)
			await tick()
			const ref = await calledRef(id)
			await webhook('status', ref, { CallStatus: 'no-answer' })
			expect((await attemptsFor(id))[0]).toMatchObject({ status: 'unanswered' })
			expect((await tick(NOW + 2 * MIN)).called).toBe(0)
			expect((await tick(NOW + 3 * MIN)).called).toBe(1)
			const attempts = await attemptsFor(id)
			expect(attempts.map((attempt) => attempt.attempt)).toEqual([1, 2])
			expect(placed).toHaveLength(2)

			await webhook('status', await calledRef(id, 2), {
				CallStatus: 'no-answer',
			})
			await tick(NOW + 10 * MIN)
			await tick(NOW + 60 * MIN)
			expect(placed).toHaveLength(2)
			expect(
				await (await getTenantDb(ORG)).select().from(orderCallAttempts),
			).toHaveLength(2)
		})

		it('treats a call the provider never reported on as over after a few minutes, and retries', async () => {
			const id = await waiting(10)
			await tick()
			expect((await tick(NOW + 4 * MIN)).called).toBe(0)
			// Five minutes of silence: it cannot still be ringing; the retry follows.
			const result = await tick(NOW + 8 * MIN)
			expect(result.called).toBe(1)
			expect(await attemptsFor(id)).toHaveLength(2)
		})

		it('retries after a call that could not be placed', async () => {
			const id = await waiting(10)
			placeFails = true
			expect((await tick()).failed).toBe(1)
			expect((await attemptsFor(id))[0]).toMatchObject({ status: 'failed' })
			placeFails = false
			expect((await tick(NOW + 3 * MIN)).called).toBe(1)
		})

		it('flags the order for Needs attention once both calls went unanswered and it is still New', async () => {
			const id = await waiting(10)
			await tick()
			await webhook('status', await calledRef(id), { CallStatus: 'no-answer' })
			await tick(NOW + 3 * MIN)
			// One call, retry pending: not flagged yet.
			const db = await getTenantDb(ORG)
			expect(await unansweredCallCounts(db, null)).toEqual([])
			await webhook('status', await calledRef(id, 2), { CallStatus: 'busy' })
			expect(await unansweredCallCounts(db, null)).toEqual([
				{ locationId: LOC, count: 1 },
			])
			// The final status was told to the App as final.
			const last = events.at(-1)!
			expect(last).toMatchObject({
				kind: 'order_call_status',
				status: 'unanswered',
				attempt: 2,
				finalUnanswered: true,
			})
			// A location-limited viewer sees only their places.
			expect(await unansweredCallCounts(db, ['elsewhere'])).toEqual([])
			// Once staff accept the order it is no longer flagged.
			await db
				.update(restaurantOrders)
				.set({ status: 'preparing' })
				.where(eq(restaurantOrders.id, id))
			expect(await unansweredCallCounts(db, null)).toEqual([])
		})
	})

	describe('pressing 1', () => {
		it('records the confirmation on the order, thanks the caller, and does not accept the order', async () => {
			const id = await waiting(10)
			await tick()
			const ref = await calledRef(id)
			await webhook('status', ref, { CallStatus: 'in-progress' })
			expect((await attemptsFor(id))[0]).toMatchObject({ status: 'answered' })
			const res = await webhook('gather', ref, { Digits: '1' })
			expect(res.status).toBe(200)
			expect(res.headers.get('content-type')).toContain('text/xml')
			const xml = await res.text()
			expect(xml).toContain('Your confirmation was recorded')
			expect(xml).not.toContain('<Gather')

			const [attempt] = await attemptsFor(id)
			expect(attempt).toMatchObject({ status: 'confirmed' })
			expect(attempt!.confirmedAt).toBe(attempt!.endedAt)
			const db = await getTenantDb(ORG)
			// It does not accept the order: staff still act on the screen.
			const [order] = await db
				.select()
				.from(restaurantOrders)
				.where(eq(restaurantOrders.id, id))
			expect(order!.status).toBe('accepted')
			// And it is on the order's history.
			const history = await listOrderPhoneCalls(db, id)
			expect(history).toEqual([
				{
					attempt: 1,
					status: 'confirmed',
					at: expect.any(Number),
					endedAt: expect.any(Number),
					confirmedAt: expect.any(Number),
				},
			])
			expect(events.at(-1)).toMatchObject({
				kind: 'order_call_status',
				status: 'confirmed',
			})

			// A late "no answer" report never undoes it, and the order is not called again.
			await webhook('status', ref, { CallStatus: 'completed' })
			expect((await attemptsFor(id))[0]).toMatchObject({ status: 'confirmed' })
			await tick(NOW + 10 * MIN)
			expect(placed).toHaveLength(1)
		})

		it('plays the message again after any other key', async () => {
			const id = await waiting(10)
			await tick()
			const res = await webhook('gather', await calledRef(id), { Digits: '5' })
			const xml = await res.text()
			expect(xml).toContain('<Gather')
			expect(xml).toMatch(/Order number \d+, pickup at/)
			expect((await attemptsFor(id))[0]!.confirmedAt).toBeNull()
		})

		it('speaks Arabic for an Arabic location', async () => {
			decision = { allowed: true, phone: '+14155550123', language: 'ar' }
			const id = await waiting(10)
			await tick()
			expect(placed[0]!.twiml).toMatch(/[؀-ۿ]/)
			const res = await webhook(
				'gather',
				await calledRef(id),
				{ Digits: '9' },
				{ lang: 'ar' },
			)
			expect(await res.text()).toMatch(/[؀-ۿ]/)
		})
	})

	describe('the signed callbacks', () => {
		it('refuses a callback with no signature, a wrong one or one for another url, and changes nothing', async () => {
			const id = await waiting(10)
			await tick()
			const ref = await calledRef(id)
			for (const signature of [
				null,
				'AAAAAAAA',
				twilioSignature(
					'wrong-token-123456',
					`${TENANT_URL}${webhookUrl('gather', ref)}`,
					{ Digits: '1' },
				),
			]) {
				const res = await webhook('gather', ref, { Digits: '1' }, { signature })
				expect(res.status).toBe(401)
			}
			// A signature for another path does not carry over.
			const wrongPath = twilioSignature(
				TWILIO_TOKEN,
				`${TENANT_URL}${webhookUrl('status', ref)}`,
				{ Digits: '1' },
			)
			expect(
				(
					await webhook(
						'gather',
						ref,
						{ Digits: '1' },
						{ signature: wrongPath },
					)
				).status,
			).toBe(401)
			// The right one for different parameters does not carry over either.
			const otherBody = twilioSignature(
				TWILIO_TOKEN,
				`${TENANT_URL}${webhookUrl('gather', ref)}`,
				{ Digits: '2' },
			)
			expect(
				(
					await webhook(
						'gather',
						ref,
						{ Digits: '1' },
						{ signature: otherBody },
					)
				).status,
			).toBe(401)
			expect(
				(
					await webhook(
						'status',
						ref,
						{ CallStatus: 'completed' },
						{ signature: 'nope' },
					)
				).status,
			).toBe(401)
			expect((await attemptsFor(id))[0]).toMatchObject({
				status: 'requested',
				confirmedAt: null,
			})
		})

		it('verifies before it reads: a bad request is refused whatever the query holds', async () => {
			const res = await app.request(
				'/webhooks/order-call/twilio/gather?o=x&ref=y',
				{
					method: 'POST',
					body: 'Digits=1',
				},
			)
			expect(res.status).toBe(401)
		})

		it('refuses an unknown provider, and the mock one outside a local run', async () => {
			expect(
				(
					await webhook(
						'gather',
						'abcdefgh1234',
						{ Digits: '1' },
						{ provider: 'acme' },
					)
				).status,
			).toBe(404)
			vi.stubEnv('NODE_ENV', 'production')
			expect(
				(
					await webhook(
						'gather',
						'abcdefgh1234',
						{ Digits: '1' },
						{ provider: 'mock' },
					)
				).status,
			).toBe(404)
		})

		it('accepts the mock provider with its own signature in a local run', async () => {
			vi.stubEnv('NODE_ENV', 'test')
			const id = await waiting(10)
			await tick()
			const ref = await calledRef(id)
			const body = new URLSearchParams({ Digits: '1' }).toString()
			const signature = crypto
				.createHmac('sha256', TWILIO_TOKEN)
				.update(body)
				.digest('hex')
			const res = await app.request(
				webhookUrl('gather', ref).replace('/twilio/', '/mock/'),
				{
					method: 'POST',
					headers: {
						'X-Mock-Signature': signature,
						'Content-Type': 'application/x-www-form-urlencoded',
					},
					body,
				},
			)
			expect(res.status).toBe(200)
			expect((await attemptsFor(id))[0]).toMatchObject({ status: 'confirmed' })
		})

		it('ignores a callback about a call this organization does not have', async () => {
			const id = await waiting(10)
			await tick()
			const ref = await calledRef(id)
			// The same call reference under another organization finds nothing.
			const url = webhookUrl('gather', ref, { org: OTHER })
			const params = { Digits: '1' }
			const res = await app.request(url, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					'X-Twilio-Signature': twilioSignature(
						TWILIO_TOKEN,
						`${TENANT_URL}${url}`,
						params,
					),
				},
				body: new URLSearchParams(params).toString(),
			})
			expect(res.status).toBe(200)
			expect((await attemptsFor(id))[0]!.confirmedAt).toBeNull()
		})

		it('refuses malformed ids', async () => {
			const params = { Digits: '1' }
			const url = '/webhooks/order-call/twilio/gather?o=%3Cscript%3E&ref=x'
			const res = await app.request(url, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					'X-Twilio-Signature': twilioSignature(
						TWILIO_TOKEN,
						`${TENANT_URL}${url}`,
						params,
					),
				},
				body: new URLSearchParams(params).toString(),
			})
			expect(res.status).toBe(400)
		})
	})

	describe('no guest details', () => {
		it("puts no guest field in the call, in any event or in the App's view of it", async () => {
			const id = await waiting(10, {
				lines: [
					{
						lineId: 'l1',
						itemId: 'i1',
						name: 'Falafel wrap',
						quantity: 1,
						unitPriceCents: 1000,
						lineTotalCents: 1000,
					},
				] as never,
				notes: 'Please call Layla on 4155550199',
			})
			await tick()
			await webhook('status', await calledRef(id), {
				CallStatus: 'in-progress',
			})
			await webhook('gather', await calledRef(id), { Digits: '1' })
			const everything = JSON.stringify([events, placed])
			for (const guest of GUEST) expect(everything).not.toContain(guest)
			expect(everything).not.toContain('Falafel')
			expect(everything).not.toContain('Olive')
			// Every event is the strict shape the App accepts.
			for (const event of events) {
				expect(orderCallEventSchema.safeParse(event).success).toBe(true)
			}
		})
	})

	describe('"Call me now"', () => {
		const post = (body: unknown, token = INTERNAL_TOKEN) =>
			app.request('/api/order-calls/test', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify(body),
			})
		const request = {
			orgId: ORG,
			locationId: LOC,
			phone: '+14155550123',
			language: 'en',
			callRef: 'abcd1234efgh5678',
		}

		it('rings the number with a sample order, writes no order data and needs the internal token', async () => {
			expect((await post(request, 'nope')).status).toBe(401)
			expect(
				(
					await app.request('/api/order-calls/test', {
						method: 'POST',
						body: JSON.stringify(request),
					})
				).status,
			).toBe(401)
			const res = await post(request)
			expect(res.status).toBe(200)
			expect(placed).toHaveLength(1)
			expect(placed[0]!.to).toBe('+14155550123')
			expect(placed[0]!.twiml).toContain(
				`Order number ${Number(ORDER_CALL_TEST_ORDER.orderNumber.slice(2))}, pickup at 6:45 PM.`,
			)
			expect(
				await (await getTenantDb(ORG)).select().from(orderCallAttempts),
			).toHaveLength(0)
			// Pressing keys on a test call is harmless.
			const url = webhookUrl('gather', `test-${request.callRef}`)
			const params = { Digits: '1' }
			const press = await app.request(url, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					'X-Twilio-Signature': twilioSignature(
						TWILIO_TOKEN,
						`${TENANT_URL}${url}`,
						params,
					),
				},
				body: new URLSearchParams(params).toString(),
			})
			expect(press.status).toBe(200)
			expect(await press.text()).toContain('Your confirmation was recorded')
		})

		it('refuses a number outside the US and Canada, bad input, and a KSA node', async () => {
			expect((await post({ ...request, phone: '+966512345678' })).status).toBe(
				400,
			)
			expect((await post({ ...request, extra: 'x' })).status).toBe(400)
			expect(
				(await post({ ...request, orgId: 'org_missing_123' })).status,
			).toBe(404)
			vi.stubEnv('DATA_REGION', 'ksa')
			expect((await post(request)).status).toBe(404)
			expect(placed).toHaveLength(0)
		})

		it('says so when the call cannot be placed', async () => {
			placeFails = true
			expect((await post(request)).status).toBe(502)
		})
	})
})
