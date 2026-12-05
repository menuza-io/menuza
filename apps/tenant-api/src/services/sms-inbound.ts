import {
	and,
	eq,
	gte,
	inArray,
	isNotNull,
	lt,
	notInArray,
	or,
} from 'drizzle-orm'
import { type SmsKeyword, smsReplyText } from '@repo/common/sms-compliance'
import {
	customers,
	customerSubscriptions,
	getTenantDb,
	marketingMessages,
	CUSTOMER_SUBSCRIPTION_TOPICS,
	runTenantTransaction,
	smsInboundEvents,
	type TenantDatabase,
	type TenantTransaction,
} from '@repo/tenant-db'
import { forEachInChunks, queryInChunks } from '../lib/chunked-in.ts'
import {
	findActiveOrganizationById,
	lookupActiveOrganizationById,
} from '../lib/origin.ts'
import { isValidPhone, normalizePhone } from '../lib/phone.ts'
import { hmacHash } from '../lib/secrets.ts'
import { setCustomerSubscription } from './marketing-audience.ts'

/**
 * Inbound text replies: STOP, START and HELP sent back to the shared
 * platform number. The webhook (`routes/sms-webhook.ts`) verifies the provider's
 * signature, then asks every organization on the node to apply the keyword to
 * its own region database. An organization acts only when it has texted that
 * phone in the last 90 days; the rest answer "no" and write nothing.
 *
 * This is the SAME consent write as the unsubscribe link and the profile
 * switch (`setCustomerSubscription`): one store, one writer.
 */

/** An organization that sent a marketing text to the phone within this window is matched. */
export const SMS_REPLY_MATCH_WINDOW_MS = 90 * 24 * 60 * 60 * 1000
/** A `Processing` marketing text this recent may be sending right now. */
export const SMS_IN_FLIGHT_WINDOW_MS = 24 * 60 * 60 * 1000
/** `sms_inbound_events` rows are pruned after this long. */
export const SMS_INBOUND_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

/** STOP ends every SMS topic: a text is a text, whatever it was about. */
const SMS_TOPICS = CUSTOMER_SUBSCRIPTION_TOPICS

export type InboundSmsInput = {
	providerMessageId: string
	/** The sender as the provider reports it. Never stored; only its HMAC. */
	from: string
	keyword: SmsKeyword
	now?: number
}

export type OrgSmsOutcome =
	| { status: 'no_match' }
	| {
			status: 'duplicate'
			organizationName: string | null
			/** False when the first delivery changed nothing: left out of confirmations. */
			applied: boolean
	  }
	| {
			status: 'applied'
			organizationName: string | null
			/** Customers whose subscriptions changed. */
			customers: number
	  }

/** Normalised E.164, or null for a number the normaliser rejects (never throws). */
export function safeNormalizePhone(raw: string): string | null {
	try {
		const phone = normalizePhone(raw)
		return isValidPhone(phone) ? phone : null
	} catch {
		return null
	}
}

/** Operator-written name for a text body: no control characters, short. */
export function replyOrganizationName(name: string | null | undefined) {
	const clean = (name ?? '')
		// eslint-disable-next-line no-control-regex
		.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
		.replace(/\s+/g, ' ')
		.trim()
	return clean.length > 40 ? `${clean.slice(0, 39).trimEnd()}…` : clean
}

/**
 * The customers of one organization that carry this phone. An exact match is
 * enough: `customers.phone` is only ever written after `normalizePhone`
 * (sign-in, popup signup), so stored values are E.164.
 */
async function customersWithPhone(
	db: Awaited<ReturnType<typeof getTenantDb>>,
	phone: string,
) {
	return db
		.select({ id: customers.id })
		.from(customers)
		.where(eq(customers.phone, phone))
}

/** Which of these customers got a marketing text within the match window. */
async function messagedRecently(
	db: Awaited<ReturnType<typeof getTenantDb>>,
	customerIds: readonly string[],
	now: number,
) {
	if (customerIds.length === 0) return false
	const rows = await queryInChunks([...customerIds], (chunk) =>
		db
			.select({ id: marketingMessages.id })
			.from(marketingMessages)
			.where(
				and(
					eq(marketingMessages.channel, 'sms'),
					// Not Failed or Cancelled (skipped, never sent). Sent and Unknown count (they may have gone out). A
					// Processing row is a send in flight (claimed, text not yet marked
					// Sent): it counts only while recent, so a STOP mid-batch is
					// honoured, while one stuck for a day (never went out) does not.
					or(
						notInArray(marketingMessages.status, [
							'Failed',
							'Cancelled',
							'Processing',
						]),
						and(
							eq(marketingMessages.status, 'Processing'),
							gte(
								marketingMessages.sentAt,
								new Date(now - SMS_IN_FLIGHT_WINDOW_MS),
							),
						),
					),
					gte(
						marketingMessages.sentAt,
						new Date(now - SMS_REPLY_MATCH_WINDOW_MS),
					),
					inArray(marketingMessages.customerId, chunk),
				),
			)
			.limit(1),
	)
	return rows.length > 0
}

/**
 * Applies one keyword to one organization. Idempotent per provider message id:
 * a retry finds its event row and does nothing. An organization that has not
 * texted the phone writes nothing at all (no event row either, so a flood of
 * replies from strangers leaves no trace in every database).
 */
export async function applyInboundSmsForOrg(
	orgId: string,
	input: InboundSmsInput,
): Promise<OrgSmsOutcome> {
	try {
		return await applyInboundSmsForOrgOnce(orgId, input)
	} catch (error) {
		// Two deliveries of one reply racing: the loser hits the unique message
		// id and rolls back. That is a duplicate, not a failure to retry.
		if (/unique|constraint/i.test(String((error as Error)?.message ?? error))) {
			const db = await getTenantDb(orgId)
			const seen = await db
				.select({ applied: smsInboundEvents.applied })
				.from(smsInboundEvents)
				.where(eq(smsInboundEvents.providerMessageId, input.providerMessageId))
				.get()
			if (seen) return duplicateOutcome(orgId, seen.applied)
		}
		throw error
	}
}

async function duplicateOutcome(
	orgId: string,
	applied: boolean,
): Promise<OrgSmsOutcome> {
	const organization = await findActiveOrganizationById(orgId).catch(() => null)
	return {
		status: 'duplicate',
		organizationName: replyOrganizationName(organization?.name) || null,
		applied,
	}
}

async function applyInboundSmsForOrgOnce(
	orgId: string,
	input: InboundSmsInput,
): Promise<OrgSmsOutcome> {
	const now = input.now ?? Date.now()
	const phone = safeNormalizePhone(input.from)
	if (!phone) return { status: 'no_match' }
	const db = await getTenantDb(orgId)

	const seen = await db
		.select({ applied: smsInboundEvents.applied })
		.from(smsInboundEvents)
		.where(eq(smsInboundEvents.providerMessageId, input.providerMessageId))
		.get()
	if (seen) return duplicateOutcome(orgId, seen.applied)

	const people = await customersWithPhone(db, phone)
	const ids = people.map((person) => person.id)
	// A phone this organization has no customer for writes no event row, so a
	// retry runs the lookup again; cheap and harmless.
	if (ids.length === 0) return { status: 'no_match' }

	let changed = 0
	if (input.keyword === 'start') {
		// START brings back what a STOP reply took away, and nothing else: an
		// opt-out the guest or the restaurant made another way stays.
		const optedOut = await queryInChunks(ids, (chunk) =>
			db
				.select({
					customerId: customerSubscriptions.customerId,
					topic: customerSubscriptions.topic,
					unsubscribedAt: customerSubscriptions.unsubscribedAt,
				})
				.from(customerSubscriptions)
				.where(
					and(
						inArray(customerSubscriptions.customerId, chunk),
						eq(customerSubscriptions.channel, 'sms'),
						eq(customerSubscriptions.source, 'sms_reply'),
						isNotNull(customerSubscriptions.unsubscribedAt),
					),
				),
		)
		if (optedOut.length === 0) {
			await recordIgnoredStart(db, input, phone, now)
			return { status: 'no_match' }
		}
		const restored = new Set<string>()
		await runTenantTransaction(db, async (tx) => {
			// Compare-and-set: `sms_reply` means "ended by STOP and untouched
			// since" (every other opt-out writer sets its own source). A row an
			// opt-out rewrote after the read above no longer matches and stays out.
			for (const row of optedOut) {
				const done = await tx
					.update(customerSubscriptions)
					.set({
						unsubscribedAt: null,
						subscribedAt: new Date(now),
						updatedAt: new Date(now),
					})
					.where(
						and(
							eq(customerSubscriptions.customerId, row.customerId),
							eq(customerSubscriptions.topic, row.topic),
							eq(customerSubscriptions.channel, 'sms'),
							eq(customerSubscriptions.source, 'sms_reply'),
							eq(customerSubscriptions.unsubscribedAt, row.unsubscribedAt!),
						),
					)
					.returning({ id: customerSubscriptions.id })
				if (done.length > 0) restored.add(row.customerId)
			}
			// The event is kept even when nothing was restored, so a provider
			// retry of this START is a duplicate and cannot undo a later STOP.
			await recordEvent(tx, input, phone, now, restored.size > 0)
		})
		// No confirmation text when nothing was restored.
		if (restored.size === 0) return { status: 'no_match' }
		changed = restored.size
	} else {
		// STOP and HELP need the organization to have texted this phone lately.
		if (!(await messagedRecently(db, ids, now))) return { status: 'no_match' }
		await runTenantTransaction(db, async (tx) => {
			if (input.keyword === 'stop') {
				// Every customer on a shared phone, every SMS topic.
				for (const customerId of ids) {
					for (const topic of SMS_TOPICS) {
						await setCustomerSubscription(tx, {
							customerId,
							topic,
							channel: 'sms',
							subscribed: false,
							source: 'sms_reply',
							now: new Date(now),
						})
					}
				}
				changed = ids.length
			}
			await recordEvent(tx, input, phone, now)
		})
	}

	// Opportunistic prune; the hourly tick also runs it. It must never turn a
	// committed STOP into a retryable failure.
	await pruneSmsInboundEventsForOrg(orgId, now)

	const organization = await findActiveOrganizationById(orgId).catch(() => null)
	return {
		status: 'applied',
		organizationName: replyOrganizationName(organization?.name) || null,
		customers: changed,
	}
}

/**
 * Remembers a START that changed nothing, so its retry is a duplicate and cannot
 * undo a later STOP. Required idempotency state: a write failure propagates (the
 * org counts as failed and the provider retries). A unique conflict is a no-op.
 */
async function recordIgnoredStart(
	db: TenantDatabase,
	input: InboundSmsInput,
	phone: string,
	now: number,
) {
	await db
		.insert(smsInboundEvents)
		.values({
			providerMessageId: input.providerMessageId,
			phoneHash: inboundPhoneHash(phone),
			keyword: input.keyword,
			applied: false,
			receivedAt: new Date(now),
		})
		.onConflictDoNothing()
		.run()
}

async function recordEvent(
	tx: Parameters<Parameters<typeof runTenantTransaction>[1]>[0],
	input: InboundSmsInput,
	phone: string,
	now: number,
	applied = true,
) {
	// The unique provider message id is the backstop for two deliveries of the
	// same reply racing each other: the loser rolls the whole write back.
	await tx.insert(smsInboundEvents).values({
		providerMessageId: input.providerMessageId,
		phoneHash: inboundPhoneHash(phone),
		keyword: input.keyword,
		applied,
		receivedAt: new Date(now),
	})
}

/** Deletes inbound events past retention. Non-fatal: logs the org id and reason only. */
export async function pruneSmsInboundEventsForOrg(
	orgId: string,
	now: number = Date.now(),
) {
	try {
		const db = await getTenantDb(orgId)
		await db
			.delete(smsInboundEvents)
			.where(
				lt(
					smsInboundEvents.receivedAt,
					new Date(now - SMS_INBOUND_RETENTION_MS),
				),
			)
			.run()
	} catch (error) {
		console.error('SMS inbound event prune failed', {
			orgId,
			reason: error instanceof Error ? error.name : 'unknown',
		})
	}
}

/** The HMAC an inbound event stores for a phone, so erasure can find it. */
export function inboundPhoneHash(phone: string): string {
	return hmacHash(`sms-inbound:${phone}`)
}

/** Erasure: deletes the inbound reply events of these phone numbers. */
export async function eraseSmsInboundEvents(
	db: TenantDatabase | TenantTransaction,
	phones: readonly string[],
) {
	if (phones.length === 0) return
	const hashes = new Set<string>()
	for (const phone of phones) {
		hashes.add(inboundPhoneHash(phone))
		try {
			hashes.add(inboundPhoneHash(normalizePhone(phone)))
		} catch {
			// A stored form that does not normalise is hashed as it is, above.
		}
	}
	await forEachInChunks([...hashes], async (chunk) => {
		await db
			.delete(smsInboundEvents)
			.where(inArray(smsInboundEvents.phoneHash, chunk))
			.run()
	})
}

export type InboundFanOut = {
	/** Every organization on this node. */
	orgIds: readonly string[]
	/** Runs the keyword in one organization (in process, or in its Durable Object). */
	applyToOrg: (orgId: string, input: InboundSmsInput) => Promise<OrgSmsOutcome>
}

export type InboundResult = {
	/** The one reply text to send back, or null when nothing was done. */
	reply: string | null
	matched: number
	duplicates: number
	failed: number
	/** Listed organizations that no longer exist or are inactive. */
	skipped: number
}

/** Names of the organizations in a sentence: up to three, then "and others". */
export function joinOrganizationNames(names: readonly string[]): string {
	const unique = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
	if (unique.length === 0) return ''
	if (unique.length === 1) return unique[0]!
	const shown = unique.slice(0, 3)
	return unique.length > 3
		? `${shown.join(', ')} and others`
		: `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}

/**
 * Applies a keyword across the node and builds the single reply. The reply is
 * built only from organizations that acted just now: a retried webhook
 * (everything a duplicate) answers nothing, so the guest never gets two
 * confirmations. An organization that fails is counted and logged by id; the
 * rest still act, and the webhook answers 500 so the provider retries it.
 */
export async function applyInboundSms(
	fanOut: InboundFanOut,
	input: InboundSmsInput,
): Promise<InboundResult> {
	const result: InboundResult = {
		reply: null,
		matched: 0,
		duplicates: 0,
		failed: 0,
		skipped: 0,
	}
	const names: string[] = []
	const duplicateNames: string[] = []
	await forEachInChunks([...fanOut.orgIds], async (chunk) => {
		await Promise.all(
			chunk.map(async (orgId) => {
				try {
					const outcome = await fanOut.applyToOrg(orgId, input)
					if (outcome.status === 'applied') {
						result.matched++
						names.push(outcome.organizationName ?? '')
					} else if (outcome.status === 'duplicate') {
						result.duplicates++
						// A first delivery that changed nothing is not named in the confirmation.
						if (outcome.applied)
							duplicateNames.push(outcome.organizationName ?? '')
					}
				} catch (error) {
					// An organization that is gone or deprovisioned but still listed
					// must not make the provider retry this message for ever.
					// Only a confirmed "gone" is skipped. A failed lookup (timeout,
					// non-OK, token problem) counts as a failure so the provider
					// retries: a missed STOP is the worst outcome.
					const lookup = await lookupActiveOrganizationById(orgId).catch(
						() => ({ status: 'error' as const }),
					)
					if (lookup.status === 'gone') {
						result.skipped++
						return
					}
					result.failed++
					console.error('Inbound text could not be applied', {
						orgId,
						reason: error instanceof Error ? error.name : 'unknown',
					})
				}
			}),
		)
	})
	if (result.matched > 0) {
		// Organizations that acted on an earlier delivery (a failed sibling made
		// the provider retry) belong in the same complete confirmation.
		result.reply = smsReplyText(
			input.keyword,
			joinOrganizationNames([...names, ...duplicateNames]),
		)
	}
	return result
}
