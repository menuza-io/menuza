import { loadBillingLocations } from './location-billing.server.ts'

export type LocationPricePreview = {
	/** Locations the subscription bills now. */
	billed: number
	/** One location's monthly amount (minor units) when the price is flat. */
	unitAmountMinor: number | null
	currency: string | null
}

/**
 * The price change shown before a location is saved (#128): only for a
 * subscription priced per location. The new location is free until it goes
 * live; then the subscription grows by one billed location. Nothing is charged
 * or changed by reading this.
 */
export async function loadLocationPricePreview(organization: {
	id: string
	billingModel: string | null
	stripeSubscriptionId: string | null
}): Promise<LocationPricePreview | null> {
	if (organization.billingModel !== 'location') return null
	const { billed } = await loadBillingLocations(organization.id)
	// Lazy: payments.server needs the Stripe key and many modules.
	const { getSubscriptionUnitPrice } =
		await import('#app/utils/payments.server.ts')
	const price = await getSubscriptionUnitPrice(
		organization.stripeSubscriptionId,
	)
	return {
		billed,
		unitAmountMinor: price?.unitAmountMinor ?? null,
		currency: price?.currency ?? null,
	}
}
