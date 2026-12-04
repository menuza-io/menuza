import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { ExpoPushProvider, type PushProvider } from '@repo/common/expo-push'
import {
	customerPushPayloadSchema,
	MAX_CUSTOMER_DEVICES,
	type CustomerPushPayload,
	type PushPlatform,
} from '@repo/common/push'
import {
	customerPushDevices,
	customerPushPreferences,
	type TenantDatabase,
} from '@repo/tenant-db'
import { isPushEnabled } from '../lib/push-switch.ts'

/**
 * Customer push (apps/customer). The device registry and the sender both live
 * in the regional tenant database and on this regional node, so a push token
 * (a delivery address tied to a person) never reaches the US control plane.
 *
 * Two kinds of message:
 *  - `service`: about the customer's own account or activity. Needs only a
 *    registered device (the customer turned notifications on in the app).
 *  - `marketing`: needs the customer's separate, explicit opt-in.
 *
 * The payload is `{ title, body, kind, url (a site path), messageId }` and
 * nothing else (`customerPushPayloadSchema` is strict).
 */

let override: PushProvider | null = null
let expo: ExpoPushProvider | null = null

/** Tests install a provider here; pass null to restore the real one. */
export function setCustomerPushProvider(provider: PushProvider | null) {
	override = provider
}

export function getCustomerPushProvider(): PushProvider {
	if (override) return override
	expo ??= new ExpoPushProvider({
		accessToken: process.env.EXPO_ACCESS_TOKEN || undefined,
	})
	return expo
}

export type CustomerPushPreferencesView = { marketing: boolean }

export async function getPushPreferences(
	db: TenantDatabase,
	customerId: string,
): Promise<CustomerPushPreferencesView> {
	const row = await db
		.select({ marketing: customerPushPreferences.marketing })
		.from(customerPushPreferences)
		.where(eq(customerPushPreferences.customerId, customerId))
		.get()
	return { marketing: row?.marketing ?? false }
}

export async function setMarketingPreference(
	db: TenantDatabase,
	customerId: string,
	marketing: boolean,
): Promise<CustomerPushPreferencesView> {
	const now = new Date()
	await db
		.insert(customerPushPreferences)
		.values({
			customerId,
			marketing,
			marketingChangedAt: now,
			updatedAt: now,
		})
		.onConflictDoUpdate({
			target: customerPushPreferences.customerId,
			set: { marketing, marketingChangedAt: now, updatedAt: now },
		})
	return { marketing }
}

/**
 * Registers (or refreshes) this phone for the customer. A token is unique:
 * when it already belongs to someone else (another customer signed in on the
 * same phone) the row moves, and the previous customer stops receiving pushes
 * on it. The oldest devices beyond the limit are dropped.
 */
export async function registerDevice(
	db: TenantDatabase,
	customerId: string,
	input: { token: string; platform: PushPlatform; locale: string },
): Promise<string> {
	const now = new Date()
	const row = await db
		.insert(customerPushDevices)
		.values({
			customerId,
			pushToken: input.token,
			platform: input.platform,
			locale: input.locale,
			createdAt: now,
			lastSeenAt: now,
		})
		.onConflictDoUpdate({
			target: customerPushDevices.pushToken,
			set: {
				customerId,
				platform: input.platform,
				locale: input.locale,
				lastSeenAt: now,
			},
		})
		.returning({ id: customerPushDevices.id })
		.get()

	const devices = await db
		.select({ id: customerPushDevices.id })
		.from(customerPushDevices)
		.where(eq(customerPushDevices.customerId, customerId))
		.orderBy(asc(customerPushDevices.lastSeenAt))
		.all()
	// The device just registered is never pruned, whatever its timestamp.
	const others = devices.filter((device) => device.id !== row.id)
	const surplus = others
		.slice(0, Math.max(0, others.length + 1 - MAX_CUSTOMER_DEVICES))
		.map((device) => device.id)
	if (surplus.length > 0) {
		await db.delete(customerPushDevices).where(
			and(
				// Only this customer's rows: a token another customer just
				// registered has moved and must survive.
				eq(customerPushDevices.customerId, customerId),
				// bounded: a customer holds at most MAX_CUSTOMER_DEVICES + 1 devices
				inArray(customerPushDevices.id, surplus),
			),
		)
	}
	return row.id
}

/** Deletes one of the customer's own devices. False when it is not theirs. */
export async function removeDevice(
	db: TenantDatabase,
	customerId: string,
	deviceId: string,
): Promise<boolean> {
	const removed = await db
		.delete(customerPushDevices)
		.where(
			and(
				eq(customerPushDevices.id, deviceId),
				eq(customerPushDevices.customerId, customerId),
			),
		)
		.returning({ id: customerPushDevices.id })
		.all()
	return removed.length > 0
}

export type SendCustomerPushResult =
	| {
			status: 'skipped'
			reason: 'disabled' | 'no_marketing_consent' | 'no_device'
	  }
	| { status: 'sent'; accepted: number; failed: number; removed: number }

/**
 * Sends one push to every device the customer registered. Throws a ZodError for
 * a payload that is not allowed (an extra field, an absolute link). Devices the
 * provider reports as gone are deleted. This is the entry point for any
 * feature that wants to notify a customer; no route exposes it to a client.
 * Callers own retries: a ticket the provider marks retryable is only counted in
 * `failed`, and receipts are not polled here.
 */
export async function sendCustomerPush(
	db: TenantDatabase,
	customerId: string,
	input: CustomerPushPayload,
): Promise<SendCustomerPushResult> {
	const payload = customerPushPayloadSchema.parse(input)
	if (!isPushEnabled()) return { status: 'skipped', reason: 'disabled' }
	if (payload.kind === 'marketing') {
		const preferences = await getPushPreferences(db, customerId)
		if (!preferences.marketing) {
			return { status: 'skipped', reason: 'no_marketing_consent' }
		}
	}
	const devices = await db
		.select({
			id: customerPushDevices.id,
			token: customerPushDevices.pushToken,
		})
		.from(customerPushDevices)
		.where(eq(customerPushDevices.customerId, customerId))
		.all()
	if (devices.length === 0) return { status: 'skipped', reason: 'no_device' }

	const messageId = payload.messageId ?? randomUUID()
	const byMessage = new Map<string, string>()
	const messages = devices.map((device) => {
		const id = `${messageId}:${device.id}`
		byMessage.set(id, device.id)
		return {
			token: device.token,
			title: payload.title,
			body: payload.body,
			data: { kind: payload.kind, url: payload.path, messageId },
			messageId: id,
		}
	})
	const tickets = await getCustomerPushProvider().send(messages)
	const gone: string[] = []
	let accepted = 0
	let failed = 0
	for (const ticket of tickets) {
		if (ticket.status === 'ok') accepted += 1
		else {
			failed += 1
			const deviceId = byMessage.get(ticket.messageId)
			if (ticket.status === 'invalid_token' && deviceId) gone.push(deviceId)
		}
	}
	if (gone.length > 0) {
		await db.delete(customerPushDevices).where(
			and(
				eq(customerPushDevices.customerId, customerId),
				// bounded: at most MAX_CUSTOMER_DEVICES devices per customer
				inArray(customerPushDevices.id, gone),
			),
		)
	}
	return { status: 'sent', accepted, failed, removed: gone.length }
}
