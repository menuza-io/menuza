import { logger } from '@repo/observability'
import {
	buildMockPayoutsSnapshot,
	fetchStripeConnectPayoutsSnapshot,
	type ProviderPayoutsSnapshot,
} from '@repo/payments'
import { getPaymentsMockStatus } from '#app/utils/payments-mock/gate.server.ts'
import { stripe } from '#app/utils/payments.server.ts'
import { normalizeShopProcessor } from '#app/utils/shop.types.ts'

export type PayoutsView =
	| { state: 'unsupported' }
	| { state: 'not-connected' }
	| { state: 'unavailable' }
	| { state: 'rate-limited' }
	| { state: 'ready'; snapshot: ProviderPayoutsSnapshot }

/**
 * Read-only balance and payout list for an organization's Stripe Connect
 * account. Only the Connect processor in the US has this view; Checkout.com
 * and Polar organizations get `unsupported`. A provider failure is logged
 * without the error body and surfaces as `unavailable`, never as a message.
 */
export async function getPayoutsView(
	organization: {
		id: string
		dataRegion: string | null
		shopPaymentProvider: string | null
		stripeConnectAccountId: string | null
	},
	request?: Request,
): Promise<PayoutsView> {
	if ((organization.dataRegion || 'us') !== 'us') {
		return { state: 'unsupported' }
	}
	if (normalizeShopProcessor(organization.shopPaymentProvider) !== 'connect') {
		return { state: 'unsupported' }
	}
	if (getPaymentsMockStatus(request).enabled) {
		return {
			state: 'ready',
			snapshot: buildMockPayoutsSnapshot({ provider: 'connect' }),
		}
	}
	if (!organization.stripeConnectAccountId) return { state: 'not-connected' }
	try {
		return {
			state: 'ready',
			snapshot: await fetchStripeConnectPayoutsSnapshot(
				stripe,
				organization.stripeConnectAccountId,
			),
		}
	} catch (error) {
		// Stripe error metadata carries no customer data; the message is left out.
		const detail = error as {
			type?: string
			code?: string
			statusCode?: number
			requestId?: string
		}
		logger.error(
			{
				organizationId: organization.id,
				name: error instanceof Error ? error.name : 'unknown',
				type: detail?.type,
				code: detail?.code,
				statusCode: detail?.statusCode,
				requestId: detail?.requestId,
			},
			'Failed to load payouts',
		)
		return { state: 'unavailable' }
	}
}
