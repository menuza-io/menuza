import { LOYALTY_SOURCE_TYPE } from '@repo/common/loyalty'
import { type TenantDatabase } from '@repo/tenant-db'

/**
 * Where loyalty reads finished events that can earn points.
 *
 * The generic loyalty module keeps no purchases of its own, so by default no
 * source is registered and nothing earns by itself (an operator can still add
 * points by hand). A vertical that takes payments registers one source per kind
 * of event once at startup, like `registerOrderSource` does for Staff. A source
 * only ever returns the facts of one event; loyalty re-reads it on every
 * attempt and never trusts an amount or a customer sent by a client.
 */

export type LoyaltyEarnFacts = {
	/** The customer the event belongs to, or null for a guest (earns nothing). */
	customerId: string | null
	/** When the event finished, in epoch milliseconds. */
	occurredAt: number
	/** Qualifying spend in minor units, after discounts and excluding tax. */
	amountMinor: number
	/** ISO 4217, upper case. */
	currency: string
	/** `open` is not finished yet; `cancelled` will never earn. */
	state: 'open' | 'completed' | 'cancelled'
}

export type LoyaltyEarnSource = {
	/** Lower case code such as `shop_order`; stored on the ledger row. */
	type: string
	/** The facts of one event, or null when it does not exist. */
	read(db: TenantDatabase, sourceRef: string): Promise<LoyaltyEarnFacts | null>
}

const sources = new Map<string, LoyaltyEarnSource>()

/**
 * Registers a source. A malformed type or a type that is already registered
 * is a programming error (two verticals, or a hot reload, would silently swap
 * the data that feeds points); pass `{ replace: true }` to replace on purpose.
 */
export function registerLoyaltyEarnSource(
	source: LoyaltyEarnSource,
	options: { replace?: boolean } = {},
) {
	if (!LOYALTY_SOURCE_TYPE.test(source.type)) {
		throw new Error(`Invalid loyalty source type: ${source.type}`)
	}
	if (sources.has(source.type) && !options.replace) {
		throw new Error(`Loyalty source already registered: ${source.type}`)
	}
	sources.set(source.type, source)
}

export function getLoyaltyEarnSource(type: string): LoyaltyEarnSource | null {
	return sources.get(type) ?? null
}

export function listLoyaltyEarnSourceTypes(): string[] {
	return [...sources.keys()].sort()
}

/** Removes every source; tests only. */
export function clearLoyaltyEarnSources() {
	sources.clear()
}
