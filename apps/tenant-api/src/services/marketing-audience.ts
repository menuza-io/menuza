import {
	customers,
	customerSubscriptions,
	loyaltyTiers,
	marketingMessages,
	type Customer,
	type CustomerSubscriptionChannel,
	type CustomerSubscriptionSource,
	type CustomerSubscriptionTopic,
	type TenantDatabase,
	type TenantTransaction,
} from '@repo/tenant-db'
import { type LoyaltyAudienceFilter } from '@repo/common/loyalty'
import { hmacHash } from '../lib/secrets.ts'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'

export type BroadcastChannel = CustomerSubscriptionChannel
export type BroadcastAudience = 'all' | 'verified' | 'unverified'

/** Binds an email subscription to the address that was confirmed. */
export function emailConsentHash(email: string): string {
	return hmacHash(`email-consent:${email.trim().toLowerCase()}`)
}

/** The topic a broadcast campaign is sent under. */
export const BROADCAST_TOPIC: CustomerSubscriptionTopic = 'marketing'

/**
 * Who a broadcast campaign may be sent to.
 *
 * `customer_subscriptions` is the single marketing consent store: a customer
 * is in the audience only with an ACTIVE subscription (`unsubscribed_at IS
 * NULL`) for the campaign's channel and topic. Having a customer row, a
 * verified phone or an order is not consent. Texts additionally need a
 * verified phone (a number only counts once its owner proved control of it);
 * emails need an address the owner confirmed (`confirmed_email_hash` matches
 * the current address): a customer-typed address is only deliverable once its
 * owner followed the emailed confirmation link (double opt-in), and a changed
 * address must be confirmed again. The `audience` rule only narrows further.
 */
export async function loadBroadcastAudience(
	db: TenantDatabase,
	params: {
		channel: BroadcastChannel
		audience?: BroadcastAudience | string | null
		topics?: readonly CustomerSubscriptionTopic[] | null
		/** Narrow to one customer (journeys check consent per send). */
		customerId?: string
		/**
		 * Narrow to these customers: a broadcast re-checks consent per batch so
		 * an unsubscribe during a long send is honoured. Keep it to one batch
		 * (the ids are bound parameters).
		 */
		customerIds?: readonly string[]
		/**
		 * A re-send to non-openers: only people this earlier broadcast reached
		 * (a message row marked Sent) who have neither opened nor clicked it.
		 * Consent is still judged as it is now.
		 */
		retargetOf?: string
		/**
		 * Narrow by loyalty standing (tier, balance range, lifetime earned). A
		 * rule that cannot be read must be passed as `'invalid'`: it matches
		 * nobody, so a damaged rule never widens a send.
		 */
		loyalty?: LoyaltyAudienceFilter | 'invalid' | null
	},
): Promise<Customer[]> {
	if (params.customerIds && params.customerIds.length === 0) return []
	if (params.loyalty === 'invalid') return []
	const standing = params.loyalty
		? await loyaltyStandingCondition(db, params.loyalty)
		: undefined
	if (standing === 'nobody') return []
	const topics = params.topics?.length ? [...params.topics] : [BROADCAST_TOPIC]
	const rows = await db
		.select({
			customer: customers,
			confirmedEmailHash: customerSubscriptions.confirmedEmailHash,
		})
		.from(customers)
		.innerJoin(
			customerSubscriptions,
			eq(customerSubscriptions.customerId, customers.id),
		)
		.where(
			and(
				eq(customerSubscriptions.channel, params.channel),
				isNull(customerSubscriptions.unsubscribedAt),
				// bounded: marketing topics are a small closed enum
				inArray(customerSubscriptions.topic, topics),
				params.customerId ? eq(customers.id, params.customerId) : undefined,
				standing,
				params.customerIds
					? // bounded: callers pass one broadcast batch (BROADCAST_BATCH_SIZE)
						inArray(customers.id, [...params.customerIds])
					: undefined,
				params.retargetOf
					? // bounded: a subquery, not a bound id list (the earlier audience is large)
						inArray(
							customers.id,
							db
								.select({ id: marketingMessages.customerId })
								.from(marketingMessages)
								.where(
									and(
										eq(marketingMessages.campaignId, params.retargetOf),
										eq(marketingMessages.status, 'Sent'),
										isNull(marketingMessages.openedAt),
										isNull(marketingMessages.clickedAt),
									),
								),
						)
					: undefined,
			),
		)
		.orderBy(asc(customers.id))
		.all()

	const byId = new Map<string, { customer: Customer; hashes: string[] }>()
	for (const row of rows) {
		const entry = byId.get(row.customer.id) ?? {
			customer: row.customer,
			hashes: [],
		}
		if (row.confirmedEmailHash) entry.hashes.push(row.confirmedEmailHash)
		byId.set(row.customer.id, entry)
	}
	let audience = [...byId.values()].map((entry) => entry.customer)
	if (params.channel === 'sms') {
		audience = audience.filter((c) => Boolean(c.phoneVerified) && c.phone)
	} else {
		audience = audience.filter((c) => {
			const email = c.email?.trim()
			return (
				Boolean(email) &&
				byId.get(c.id)!.hashes.includes(emailConsentHash(email!))
			)
		})
	}
	if (params.audience === 'verified') {
		audience = audience.filter((c) => Boolean(c.phoneVerified))
	} else if (params.audience === 'unverified') {
		audience = audience.filter((c) => !c.phoneVerified)
	}
	return audience
}

/**
 * The SQL for a loyalty rule, or `'nobody'` when it names a tier that is gone.
 * A customer with no account counts as zero balance and zero lifetime. A tier
 * is the band from its threshold up to the next tier's threshold.
 */
async function loyaltyStandingCondition(
	db: TenantDatabase,
	rule: LoyaltyAudienceFilter,
) {
	const balance = sql`COALESCE((SELECT a.balance FROM loyalty_accounts a WHERE a.customer_id = ${customers.id}), 0)`
	const lifetime = sql`COALESCE((SELECT a.lifetime_earned FROM loyalty_accounts a WHERE a.customer_id = ${customers.id}), 0)`
	const parts = []
	if (rule.minBalance !== undefined)
		parts.push(sql`${balance} >= ${rule.minBalance}`)
	if (rule.maxBalance !== undefined)
		parts.push(sql`${balance} <= ${rule.maxBalance}`)
	if (rule.minLifetimeEarned !== undefined) {
		parts.push(sql`${lifetime} >= ${rule.minLifetimeEarned}`)
	}
	if (rule.tierId !== undefined) {
		const tiers = await db
			.select({ id: loyaltyTiers.id, threshold: loyaltyTiers.threshold })
			.from(loyaltyTiers)
			.orderBy(asc(loyaltyTiers.threshold), asc(loyaltyTiers.id))
		const index = tiers.findIndex((tier) => tier.id === rule.tierId)
		if (index === -1) return 'nobody' as const
		parts.push(sql`${lifetime} >= ${tiers[index]!.threshold}`)
		const next = tiers[index + 1]
		if (next) parts.push(sql`${lifetime} < ${next.threshold}`)
	}
	return parts.length > 0 ? and(...parts) : undefined
}

/**
 * Whether one customer may get a marketing message on this channel now, by
 * the same rules as a broadcast audience (active subscription, verified phone
 * for texts, confirmed address for email).
 */
export async function hasMarketingConsent(
	db: TenantDatabase,
	customerId: string,
	channel: BroadcastChannel,
): Promise<boolean> {
	const audience = await loadBroadcastAudience(db, { channel, customerId })
	return audience.length > 0
}

/**
 * Records a consent change for one customer, topic and channel. Opting out
 * keeps the row as the record; opting in again clears it. `source: 'import'`
 * is the path for backfilling consent a business already holds (for example
 * from a previous mailing list); only import addresses whose owners agreed.
 */
export async function setCustomerSubscription(
	db: TenantDatabase | TenantTransaction,
	params: {
		customerId: string
		topic: CustomerSubscriptionTopic
		channel: CustomerSubscriptionChannel
		subscribed: boolean
		source: CustomerSubscriptionSource
		now?: Date
		/**
		 * The address to bind an email subscription to as already confirmed.
		 * Default: the customer's current address for `operator` and `import`
		 * (someone vouching for it), none otherwise: a customer-made email
		 * subscription stays pending until the owner confirms (see
		 * `confirmCustomerSubscription`).
		 */
		confirmedEmail?: string | null
	},
): Promise<void> {
	const now = params.now ?? new Date()
	let confirmedEmail = params.confirmedEmail
	if (
		confirmedEmail === undefined &&
		params.channel === 'email' &&
		(params.source === 'operator' || params.source === 'import')
	) {
		const row = await db
			.select({ email: customers.email })
			.from(customers)
			.where(eq(customers.id, params.customerId))
			.get()
		confirmedEmail = row?.email
	}
	const confirmedEmailHash =
		params.channel === 'email' && confirmedEmail?.trim()
			? emailConsentHash(confirmedEmail)
			: null
	if (params.subscribed) {
		await db
			.insert(customerSubscriptions)
			.values({
				customerId: params.customerId,
				topic: params.topic,
				channel: params.channel,
				source: params.source,
				subscribedAt: now,
				unsubscribedAt: null,
				confirmedEmailHash,
				updatedAt: now,
			})
			.onConflictDoUpdate({
				target: [
					customerSubscriptions.customerId,
					customerSubscriptions.topic,
					customerSubscriptions.channel,
				],
				set: {
					source: params.source,
					subscribedAt: now,
					unsubscribedAt: null,
					confirmedEmailHash,
					// The confirmation send clock (confirmationSentAt/Hash) is kept:
					// it throttles resends to one address across opt-in cycles.
					updatedAt: now,
				},
			})
			.run()
		return
	}
	await db
		.update(customerSubscriptions)
		.set({
			unsubscribedAt: now,
			updatedAt: now,
			// `sms_reply` means "ended by STOP and untouched since": every opt-out
			// writer records its own source, so a later profile or operator
			// opt-out takes the row away from STOP and START leaves it out.
			source: params.source,
		})
		.where(
			and(
				eq(customerSubscriptions.customerId, params.customerId),
				eq(customerSubscriptions.topic, params.topic),
				eq(customerSubscriptions.channel, params.channel),
				params.source === 'sms_reply'
					? isNull(customerSubscriptions.unsubscribedAt)
					: undefined,
			),
		)
		.run()
}

/**
 * Binds a pending email subscription to the address its owner confirmed.
 * Returns false when the subscription is gone or was opted out meanwhile.
 */
export async function confirmCustomerSubscription(
	db: TenantDatabase,
	params: {
		customerId: string
		topic: CustomerSubscriptionTopic
		email: string
		now?: Date
	},
): Promise<boolean> {
	const now = params.now ?? new Date()
	const rows = await db
		.update(customerSubscriptions)
		.set({ confirmedEmailHash: emailConsentHash(params.email), updatedAt: now })
		.where(
			and(
				eq(customerSubscriptions.customerId, params.customerId),
				eq(customerSubscriptions.topic, params.topic),
				eq(customerSubscriptions.channel, 'email'),
				isNull(customerSubscriptions.unsubscribedAt),
			),
		)
		.returning({ id: customerSubscriptions.id })
	return rows.length > 0
}
