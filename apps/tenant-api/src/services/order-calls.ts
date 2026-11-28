import { randomBytes } from 'node:crypto'
import { kdsFireAt } from '@repo/common/kds'
import {
	ORDER_CALL_TEST_ORDER,
	type OrderCallDecision,
	type OrderCallFulfillment,
	type OrderCallLanguage,
	orderCallGatherAnswer,
	orderCallPrompt,
	orderCallTwiml,
	UNSTARTED_CALL_HOURLY_CAP,
	UNSTARTED_CALL_MAX_ATTEMPTS,
	UNSTARTED_CALL_RETRY_MINUTES,
} from '@repo/common/order-calls'
import {
	and,
	asc,
	count,
	desc,
	eq,
	gte,
	inArray,
	isNotNull,
	sql,
} from 'drizzle-orm'
import {
	getTenantDb,
	orderCallAttempts,
	type OrderCallAttempt,
	restaurantOrders,
	type TenantDatabase,
} from '@repo/tenant-db'
import { chunkIds } from '../lib/chunked-in.ts'
import { consentBaseUrl } from '../lib/email-consent.ts'
import { postOrderCallEvent } from '../lib/order-call-events.ts'
import {
	orderCallsAvailableOnNode,
	placeOrderCall,
} from '../lib/order-call-provider.ts'
import { fetchOrdersAlertSettings } from '../lib/orders-alerts.ts'
import { loadKitchenConfig } from './kds-service.ts'
import { WAITING_ORDER_STATUSES } from './order-alerts.ts'

/**
 * Call us if an online order is not started (#258), the region half.
 *
 * The orders tick finds an online order that is still New past its wait (the
 * kitchen fire time for a scheduled order, the placed time for an ASAP one) and
 * asks the App whether to call about it: the App owns the setting, the number,
 * the opening hours, a paused location and the hourly cap. When the App says
 * yes, this node places the call (Twilio lives on the US node only) with a fixed
 * recorded prompt: the order number, the order type and the time, and "press 1".
 * Nothing about the guest is in the call or in any event.
 *
 * Each call is one `order_call_attempts` row (at most two per order: the retry
 * waits three minutes). The provider's signed webhooks move the row along: a 1
 * confirms it (and it is on the order's history), a call that ends without a 1
 * counts as unanswered. An order that is accepted, cancelled or otherwise past
 * New before a call is never called, and an order is never called after it was
 * confirmed.
 */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
/** A call this old with no report from the provider is treated as over. */
const STALE_CALL_MS = 5 * MINUTE
const DEFERRED_RETRY_MS = 5 * MINUTE
const BATCH = 100

export const SPOKEN_TIME_LOCALES: Record<OrderCallLanguage, string> = {
	en: 'en-US',
	ar: 'ar-SA-u-nu-latn',
}

/** `6:45 PM` in the location's own time zone, in the call's language. */
export function spokenTime(
	atMs: number,
	timeZone: string,
	language: OrderCallLanguage,
): string {
	const format = (zone: string) =>
		new Intl.DateTimeFormat(SPOKEN_TIME_LOCALES[language], {
			hour: 'numeric',
			minute: '2-digit',
			timeZone: zone,
		}).format(new Date(atMs))
	try {
		return format(timeZone || 'UTC')
	} catch {
		return format('UTC')
	}
}

/** The sample order a test call speaks: a fixed number, type and clock time. */
export function testCallPrompt(language: OrderCallLanguage) {
	return orderCallPrompt({
		language,
		orderNumber: ORDER_CALL_TEST_ORDER.orderNumber,
		fulfillment: ORDER_CALL_TEST_ORDER.fulfillment,
		// A clock reading, not a conversion: the test says "6:45 PM" whatever the zone.
		timeText: spokenTime(
			Date.UTC(
				2026,
				0,
				1,
				ORDER_CALL_TEST_ORDER.hour,
				ORDER_CALL_TEST_ORDER.minute,
			),
			'UTC',
			language,
		),
	})
}

export function newCallRef(): string {
	return randomBytes(16).toString('base64url')
}

/** The base of the signed webhook URLs the provider calls back on this node. */
function webhookBase(): string | null {
	return consentBaseUrl()
}

export function orderCallWebhookUrls(input: {
	provider: 'twilio' | 'mock'
	orgId: string
	callRef: string
	language: OrderCallLanguage
}) {
	const base = webhookBase()
	if (!base) return null
	const query = new URLSearchParams({
		o: input.orgId,
		ref: input.callRef,
		l: input.language,
	}).toString()
	return {
		gather: `${base}/webhooks/order-call/${input.provider}/gather?${query}`,
		status: `${base}/webhooks/order-call/${input.provider}/status?${query}`,
	}
}

function providerName(): 'twilio' | 'mock' {
	// Twilio unless this is an explicit local run without keys.
	return process.env.TWILIO_ACCOUNT_SID ? 'twilio' : 'mock'
}

type CandidateOrder = {
	id: string
	number: string
	fulfillment: string
	scheduledFor: Date | null
	createdAt: Date | null
	paidAt: Date | null
	promisedAt: Date | null
	locationTimezone: string | null
	locationId: string
}

const candidateColumns = {
	id: restaurantOrders.id,
	number: restaurantOrders.number,
	fulfillment: restaurantOrders.fulfillment,
	scheduledFor: restaurantOrders.scheduledFor,
	createdAt: restaurantOrders.createdAt,
	paidAt: restaurantOrders.paidAt,
	promisedAt: restaurantOrders.promisedAt,
	locationTimezone: restaurantOrders.locationTimezone,
	locationId: restaurantOrders.locationId,
}

/** An online pickup or delivery order that is still New and stands (paid, free or pay at handoff). */
function stillNew(locationId: string) {
	return and(
		eq(restaurantOrders.locationId, locationId),
		inArray(restaurantOrders.status, [...WAITING_ORDER_STATUSES]),
		sql`${restaurantOrders.fulfillment} <> 'dine_in'`,
		sql`${restaurantOrders.tabId} is null`,
		sql`${restaurantOrders.tableId} is null`,
		sql`(${restaurantOrders.paymentMethod} = 'handoff' or ${restaurantOrders.paymentStatus} in ('paid', 'not_required'))`,
	)
}

/** When the order should have been started: the kitchen fire time, or the placed time. */
async function shouldHaveStartedAt(
	db: TenantDatabase,
	order: CandidateOrder,
	configs: Map<string, Awaited<ReturnType<typeof loadKitchenConfig>>>,
	now: number,
): Promise<number> {
	const placed = (order.paidAt ?? order.createdAt)?.getTime() ?? now
	if (!order.scheduledFor) return placed
	let config = configs.get(order.locationId)
	if (!config) {
		config = await loadKitchenConfig(db, order.locationId)
		configs.set(order.locationId, config)
	}
	return kdsFireAt(
		{
			createdAt: order.createdAt?.getTime() ?? now,
			dueAt: order.scheduledFor.getTime(),
		},
		config,
	)
}

export type UnstartedCallTickResult = {
	called: number
	deferred: number
	failed: number
	nextDueAt: number | null
}

const NOTHING: UnstartedCallTickResult = {
	called: 0,
	deferred: 0,
	failed: 0,
	nextDueAt: null,
}

/**
 * A call that has ended (the provider said so) or that is too old to still be
 * ringing without a report, and was not confirmed.
 */
function callOver(attempt: OrderCallAttempt, now: number): boolean {
	if (attempt.confirmedAt) return false
	if (
		attempt.status === 'unanswered' ||
		attempt.status === 'failed' ||
		attempt.endedAt
	) {
		return true
	}
	return (
		attempt.status !== 'deferred' && now - attempt.createdAt >= STALE_CALL_MS
	)
}

/**
 * The orders tick for one organization: for every location with the call on,
 * finds online orders still New past their wait and calls about them. Counts
 * only; never throws on a call that fails (the row says `failed`).
 */
export async function runUnstartedCallTickForOrg(
	orgId: string,
	options: { now?: number; db?: TenantDatabase } = {},
): Promise<UnstartedCallTickResult> {
	if (!orderCallsAvailableOnNode()) return { ...NOTHING }
	const now = options.now ?? Date.now()
	const settings = await fetchOrdersAlertSettings(orgId, now)
	if (!settings) return { ...NOTHING, nextDueAt: now + 2 * MINUTE }
	const locations = settings.locations.filter(
		(location) => location.unstartedCall,
	)
	if (locations.length === 0) return { ...NOTHING }
	const db = options.db ?? (await getTenantDb(orgId))
	const result: UnstartedCallTickResult = { ...NOTHING }
	let nextDue: number | null = null
	const soonest = (at: number) => {
		nextDue = nextDue === null ? at : Math.min(nextDue, at)
	}
	const configs = new Map<
		string,
		Awaited<ReturnType<typeof loadKitchenConfig>>
	>()

	for (const location of locations) {
		const waitMs = location.unstartedCall!.waitMinutes * MINUTE
		const orders = (await db
			.select(candidateColumns)
			.from(restaurantOrders)
			.where(stillNew(location.id))
			.orderBy(asc(restaurantOrders.createdAt))
			.limit(BATCH)) as CandidateOrder[]
		if (orders.length === 0) continue

		const attemptsByOrder = new Map<string, OrderCallAttempt[]>()
		for (const ids of chunkIds(orders.map((order) => order.id))) {
			const rows = await db
				.select()
				.from(orderCallAttempts)
				.where(inArray(orderCallAttempts.orderId, ids))
				.orderBy(asc(orderCallAttempts.attempt))
			for (const row of rows) {
				attemptsByOrder.set(row.orderId, [
					...(attemptsByOrder.get(row.orderId) ?? []),
					row,
				])
			}
		}
		const [placedLastHour] = await db
			.select({ total: count() })
			.from(orderCallAttempts)
			.where(
				and(
					eq(orderCallAttempts.locationId, location.id),
					gte(orderCallAttempts.createdAt, now - HOUR),
					sql`${orderCallAttempts.status} not in ('deferred', 'skipped')`,
				),
			)
		let placedThisHour = placedLastHour?.total ?? 0

		for (const order of orders) {
			const attempts = attemptsByOrder.get(order.id) ?? []
			const last = attempts.at(-1)
			// Confirmed by phone: never called again. Two calls: no more.
			if (attempts.some((attempt) => attempt.confirmedAt)) continue
			let attemptNumber = 1
			let reuse: OrderCallAttempt | null = null
			let dueAt = (await shouldHaveStartedAt(db, order, configs, now)) + waitMs
			if (last) {
				if (last.status === 'deferred') {
					attemptNumber = last.attempt
					reuse = last
					dueAt = Math.max(dueAt, last.nextAttemptAt ?? 0)
				} else {
					if (last.attempt >= UNSTARTED_CALL_MAX_ATTEMPTS) continue
					if (!callOver(last, now)) {
						// Still ringing: look again when it should be over.
						soonest(last.createdAt + STALE_CALL_MS)
						continue
					}
					attemptNumber = last.attempt + 1
					dueAt = Math.max(
						dueAt,
						(last.endedAt ?? last.createdAt) +
							UNSTARTED_CALL_RETRY_MINUTES * MINUTE,
					)
				}
			}
			if (now < dueAt) {
				soonest(dueAt)
				continue
			}
			if (placedThisHour >= UNSTARTED_CALL_HOURLY_CAP) {
				// The location has called enough this hour: try again a little later.
				soonest(now + 5 * MINUTE)
				continue
			}
			const outcome = await callAbout(
				db,
				orgId,
				order,
				attemptNumber,
				reuse,
				now,
			)
			if (outcome === 'called') {
				result.called++
				placedThisHour++
				soonest(now + STALE_CALL_MS)
			} else if (outcome === 'deferred') {
				result.deferred++
				soonest(now + DEFERRED_RETRY_MS)
			} else if (outcome === 'failed') {
				result.failed++
				placedThisHour++
				soonest(now + UNSTARTED_CALL_RETRY_MINUTES * MINUTE)
			} else if (outcome === 'retry') {
				soonest(now + 2 * MINUTE)
			}
		}
	}
	return { ...result, nextDueAt: nextDue }
}

type CallOutcome = 'called' | 'deferred' | 'failed' | 'retry' | 'gone'

/** Claims the attempt, asks the App, places the call, and records how it went. */
async function callAbout(
	db: TenantDatabase,
	orgId: string,
	order: CandidateOrder,
	attempt: number,
	reuse: OrderCallAttempt | null,
	now: number,
): Promise<CallOutcome> {
	// The order may have been accepted a moment ago: check once more, right
	// before anything is asked or dialled.
	const [fresh] = await db
		.select({ id: restaurantOrders.id })
		.from(restaurantOrders)
		.where(and(eq(restaurantOrders.id, order.id), stillNew(order.locationId)))
		.limit(1)
	if (!fresh) return 'gone'

	let row: OrderCallAttempt
	if (reuse) {
		row = reuse
	} else {
		const [claimed] = await db
			.insert(orderCallAttempts)
			.values({
				orderId: order.id,
				locationId: order.locationId,
				attempt,
				callRef: newCallRef(),
				status: 'requested',
				createdAt: now,
				updatedAt: now,
			})
			.onConflictDoNothing()
			.returning()
		// Another pass claimed this attempt first.
		if (!claimed) return 'gone'
		row = claimed
	}

	const fulfillment: OrderCallFulfillment =
		order.fulfillment === 'delivery' ? 'delivery' : 'pickup'
	const shouldHaveStartedAtMs =
		(await shouldHaveStartedAt(db, order, new Map(), now)) || now
	const posted = await postOrderCallEvent({
		kind: 'order_still_new',
		orgId,
		locationId: order.locationId,
		orderId: order.id,
		orderNumber: order.number,
		fulfillment,
		scheduledForMs: order.scheduledFor ? order.scheduledFor.getTime() : null,
		shouldHaveStartedAtMs,
		attempt,
		callRef: row.callRef,
	})
	if (posted.status !== 'delivered' || !posted.decision) {
		// The App could not answer: give the claim back so the next pass asks again.
		if (!reuse) {
			await db.delete(orderCallAttempts).where(eq(orderCallAttempts.id, row.id))
		}
		return posted.status === 'rejected' ? 'deferred' : 'retry'
	}
	const decision: OrderCallDecision = posted.decision
	// Accepted, cancelled or moved on while the App was thinking: no call.
	const [stillThere] = await db
		.select({ id: restaurantOrders.id })
		.from(restaurantOrders)
		.where(and(eq(restaurantOrders.id, order.id), stillNew(order.locationId)))
		.limit(1)
	if (!stillThere) {
		if (!reuse) {
			await db.delete(orderCallAttempts).where(eq(orderCallAttempts.id, row.id))
		}
		return 'gone'
	}
	if (!decision.allowed) {
		await db
			.update(orderCallAttempts)
			.set({
				status: 'deferred',
				nextAttemptAt: now + DEFERRED_RETRY_MS,
				updatedAt: now,
			})
			.where(eq(orderCallAttempts.id, row.id))
		return 'deferred'
	}

	const urls = orderCallWebhookUrls({
		provider: providerName(),
		orgId,
		callRef: row.callRef,
		language: decision.language,
	})
	if (!urls) {
		await db
			.update(orderCallAttempts)
			.set({ status: 'failed', endedAt: now, updatedAt: now })
			.where(eq(orderCallAttempts.id, row.id))
		await reportStatus(orgId, order, row, 'failed', now)
		return 'failed'
	}
	const timeMs =
		order.scheduledFor?.getTime() ??
		order.promisedAt?.getTime() ??
		shouldHaveStartedAtMs
	const prompt = orderCallPrompt({
		language: decision.language,
		orderNumber: order.number,
		fulfillment,
		timeText: spokenTime(
			timeMs,
			order.locationTimezone ?? 'UTC',
			decision.language,
		),
	})
	const placed = await placeOrderCall({
		to: decision.phone,
		twiml: orderCallTwiml({
			prompt,
			language: decision.language,
			gatherUrl: urls.gather,
		}),
		statusCallbackUrl: urls.status,
	})
	if (!placed.ok) {
		await db
			.update(orderCallAttempts)
			.set({ status: 'failed', endedAt: now, updatedAt: now })
			.where(eq(orderCallAttempts.id, row.id))
		await reportStatus(orgId, order, row, 'failed', now)
		return 'failed'
	}
	await db
		.update(orderCallAttempts)
		.set({
			status: 'requested',
			providerCallId: placed.providerCallId,
			nextAttemptAt: null,
			createdAt: reuse ? now : row.createdAt,
			updatedAt: now,
		})
		.where(eq(orderCallAttempts.id, row.id))
	return 'called'
}

async function reportStatus(
	orgId: string,
	order: Pick<CandidateOrder, 'id' | 'number' | 'locationId'>,
	row: Pick<OrderCallAttempt, 'attempt' | 'callRef'>,
	status: 'requested' | 'answered' | 'confirmed' | 'unanswered' | 'failed',
	atMs: number,
	finalUnanswered = false,
) {
	await postOrderCallEvent({
		kind: 'order_call_status',
		orgId,
		locationId: order.locationId,
		orderId: order.id,
		orderNumber: order.number,
		attempt: row.attempt as 1 | 2,
		callRef: row.callRef,
		status,
		atMs,
		finalUnanswered,
	}).catch(() => undefined)
}

// ---------------------------------------------------------------------------
// The provider's signed callbacks
// ---------------------------------------------------------------------------

export type CallWebhookInput = {
	orgId: string
	callRef: string
	language: OrderCallLanguage
	/** The key pressed (`Digits`), on the gather callback. */
	digits?: string
	/** The provider's call status word, on the status callback. */
	callStatus?: string
	gatherUrl: string
	now?: number
}

async function findAttempt(db: TenantDatabase, callRef: string) {
	const [row] = await db
		.select()
		.from(orderCallAttempts)
		.where(eq(orderCallAttempts.callRef, callRef))
		.limit(1)
	if (!row) return null
	const [order] = await db
		.select(candidateColumns)
		.from(restaurantOrders)
		.where(eq(restaurantOrders.id, row.orderId))
		.limit(1)
	return order ? { row, order: order as CandidateOrder } : null
}

async function promptFor(
	order: CandidateOrder,
	language: OrderCallLanguage,
	now: number,
) {
	const fulfillment: OrderCallFulfillment =
		order.fulfillment === 'delivery' ? 'delivery' : 'pickup'
	const timeMs =
		order.scheduledFor?.getTime() ??
		order.promisedAt?.getTime() ??
		(order.paidAt ?? order.createdAt)?.getTime() ??
		now
	return orderCallPrompt({
		language,
		orderNumber: order.number,
		fulfillment,
		timeText: spokenTime(timeMs, order.locationTimezone ?? 'UTC', language),
	})
}

/**
 * A key was pressed. `1` confirms: the attempt is `confirmed` with the time, the
 * App is told, and the caller hears thanks. Any other key plays the message
 * again. Confirming does not accept the order: staff still act on the screen.
 */
export async function handleOrderCallGather(
	input: CallWebhookInput,
): Promise<string> {
	const now = input.now ?? Date.now()
	const db = await getTenantDb(input.orgId)
	const found = input.callRef.startsWith('test-')
		? null
		: await findAttempt(db, input.callRef)
	if (!found) {
		// A test call, or one this node does not know: thank them and hang up (a
		// key other than 1 plays the sample again).
		return orderCallGatherAnswer({
			prompt: testCallPrompt(input.language),
			language: input.language,
			confirmed: input.digits === '1',
			gatherUrl: input.gatherUrl,
		})
	}
	const { row, order } = found
	const prompt = await promptFor(order, input.language, now)
	const confirmed = input.digits === '1'
	if (confirmed && !row.confirmedAt) {
		await db
			.update(orderCallAttempts)
			.set({
				status: 'confirmed',
				confirmedAt: now,
				endedAt: now,
				updatedAt: now,
			})
			.where(
				and(
					eq(orderCallAttempts.id, row.id),
					sql`${orderCallAttempts.confirmedAt} is null`,
				),
			)
		await reportStatus(input.orgId, order, row, 'confirmed', now)
	}
	return orderCallGatherAnswer({
		prompt,
		language: input.language,
		confirmed,
		gatherUrl: input.gatherUrl,
	})
}

const ANSWERED = new Set(['answered', 'in-progress'])
const NOT_ANSWERED = new Set(['busy', 'no-answer', 'canceled'])

/**
 * The provider reported the call's progress. Answered without a press is still
 * "answered" until it ends; a call that ends without a 1 is `unanswered` (and
 * `failed` when the provider could not place it). A confirmed call never goes
 * back. When the second call ends this way and the order is still New, the App
 * is told so, and the order is flagged in the Needs attention feed.
 */
export async function handleOrderCallStatus(
	input: CallWebhookInput,
): Promise<void> {
	const now = input.now ?? Date.now()
	const word = (input.callStatus ?? '').toLowerCase()
	const db = await getTenantDb(input.orgId)
	const found = await findAttempt(db, input.callRef)
	if (!found) return
	const { row, order } = found
	if (row.confirmedAt) return

	let status: 'answered' | 'unanswered' | 'failed' | null = null
	if (ANSWERED.has(word)) status = 'answered'
	else if (NOT_ANSWERED.has(word)) status = 'unanswered'
	else if (word === 'failed') status = 'failed'
	else if (word === 'completed') status = 'unanswered'
	if (!status || status === row.status) return

	const ended = status !== 'answered'
	await db
		.update(orderCallAttempts)
		.set({ status, ...(ended ? { endedAt: now } : {}), updatedAt: now })
		.where(
			and(
				eq(orderCallAttempts.id, row.id),
				sql`${orderCallAttempts.confirmedAt} is null`,
			),
		)
	let finalUnanswered = false
	if (ended && row.attempt >= UNSTARTED_CALL_MAX_ATTEMPTS) {
		const [stillThere] = await db
			.select({ id: restaurantOrders.id })
			.from(restaurantOrders)
			.where(and(eq(restaurantOrders.id, order.id), stillNew(order.locationId)))
			.limit(1)
		finalUnanswered = Boolean(stillThere)
	}
	await reportStatus(input.orgId, order, row, status, now, finalUnanswered)
}

// ---------------------------------------------------------------------------
// What the operator screens read
// ---------------------------------------------------------------------------

export type OrderPhoneCall = {
	attempt: number
	status: string
	at: number
	endedAt: number | null
	confirmedAt: number | null
}

/** The calls made about one order, for its history: attempt, status and times. */
export async function listOrderPhoneCalls(
	db: TenantDatabase,
	orderId: string,
): Promise<OrderPhoneCall[]> {
	const rows = await db
		.select()
		.from(orderCallAttempts)
		.where(
			and(
				eq(orderCallAttempts.orderId, orderId),
				sql`${orderCallAttempts.status} not in ('deferred', 'skipped')`,
			),
		)
		.orderBy(asc(orderCallAttempts.attempt))
	return rows.map((row) => ({
		attempt: row.attempt,
		status: row.status,
		at: row.createdAt,
		endedAt: row.endedAt,
		confirmedAt: row.confirmedAt,
	}))
}

/**
 * Orders that are still New after both calls went unanswered, per location:
 * the count the Needs attention feed shows (#82). Ids and counts only.
 */
export async function unansweredCallCounts(
	db: TenantDatabase,
	locationIds: readonly string[] | null,
): Promise<Array<{ locationId: string; count: number }>> {
	const rows = await db
		.select({
			locationId: orderCallAttempts.locationId,
			total: sql<number>`count(distinct ${orderCallAttempts.orderId})`,
		})
		.from(orderCallAttempts)
		.innerJoin(
			restaurantOrders,
			eq(restaurantOrders.id, orderCallAttempts.orderId),
		)
		.where(
			and(
				eq(orderCallAttempts.attempt, UNSTARTED_CALL_MAX_ATTEMPTS),
				inArray(orderCallAttempts.status, ['unanswered', 'failed']),
				isNotNull(orderCallAttempts.endedAt),
				inArray(restaurantOrders.status, [...WAITING_ORDER_STATUSES]),
				sql`${restaurantOrders.fulfillment} <> 'dine_in'`,
				sql`not exists (select 1 from order_call_attempts c where c.order_id = ${orderCallAttempts.orderId} and c.confirmed_at is not null)`,
			),
		)
		.groupBy(orderCallAttempts.locationId)
		.orderBy(desc(sql`count(distinct ${orderCallAttempts.orderId})`))
	return rows
		.filter(
			(row) => locationIds === null || locationIds.includes(row.locationId),
		)
		.map((row) => ({ locationId: row.locationId, count: Number(row.total) }))
}

// ---------------------------------------------------------------------------
// "Call me now"
// ---------------------------------------------------------------------------

/**
 * Places the test call to the owner's own number with a sample order, so they
 * hear it once. It uses the same prompt and the same signed callbacks, writes no
 * order row and carries no order data: the sample is a fixed order number, a type
 * and a time.
 */
export async function placeOrderCallTest(input: {
	orgId: string
	phone: string
	language: OrderCallLanguage
	callRef: string
}): Promise<{ ok: true } | { ok: false; error: 'unavailable' | 'failed' }> {
	const urls = orderCallWebhookUrls({
		provider: providerName(),
		orgId: input.orgId,
		callRef: `test-${input.callRef}`,
		language: input.language,
	})
	if (!urls) return { ok: false, error: 'unavailable' }
	const prompt = testCallPrompt(input.language)
	const placed = await placeOrderCall({
		to: input.phone,
		twiml: orderCallTwiml({
			prompt,
			language: input.language,
			gatherUrl: urls.gather,
		}),
		statusCallbackUrl: urls.status,
	})
	return placed.ok ? { ok: true } : { ok: false, error: placed.error }
}
