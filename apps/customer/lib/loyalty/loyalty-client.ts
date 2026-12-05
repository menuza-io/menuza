import { z } from 'zod'
import { ApiError } from '../api/api-error'
import { buildUrl, decodeResponse, performRequest } from '../api/request'
import { type CustomerSession } from '../session/customer-session'

const tierStandingSchema = z.object({
	current: z.object({ name: z.string(), multiplierBp: z.number() }).nullable(),
	next: z
		.object({
			name: z.string(),
			threshold: z.number(),
			pointsToGo: z.number(),
		})
		.nullable(),
})

/** Mirrors `LoyaltyWallet` in `@repo/common/loyalty`. */
export const loyaltyWalletSchema = z.object({
	program: z.object({
		status: z.enum(['paused', 'active']),
		unitLabel: z.enum(['points', 'stars']),
	}),
	balance: z.number(),
	lifetimeEarned: z.number(),
	redemptions: z.array(
		z.object({
			id: z.string(),
			rewardId: z.string(),
			rewardName: z.string(),
			points: z.number(),
			state: z.enum(['held', 'confirmed', 'cancelled']),
		}),
	),
	tier: tierStandingSchema.nullable(),
	expiry: z
		.object({
			months: z.number(),
			nextExpiryAt: z.number().nullable(),
			nextExpiryPoints: z.number(),
			expiringWithin30d: z.number(),
		})
		.nullable(),
})
export type LoyaltyWallet = z.infer<typeof loyaltyWalletSchema>

const walletEnvelopeSchema = z.object({ wallet: loyaltyWalletSchema })

/**
 * The customer's own points wallet, read straight from their organization's
 * regional tenant-api (`/loyalty/wallet`). Balances are customer data: no
 * proxy, no control plane.
 */
export class LoyaltyClient {
	readonly #session: CustomerSession

	constructor(session: CustomerSession) {
		this.#session = session
	}

	/** The wallet, or null when loyalty is not offered here (flag off, older node). */
	async wallet(): Promise<LoyaltyWallet | null> {
		const path = '/loyalty/wallet'
		const { client } = this.#session
		try {
			const response = await this.#session.authorized((accessToken) =>
				performRequest(client.transport, {
					method: 'GET',
					url: buildUrl(client.regionalBaseUrl(), path),
					headers: {
						Accept: 'application/json',
						Authorization: `Bearer ${accessToken}`,
					},
					timeoutMs: client.configuration.requestTimeoutMs,
				}),
			)
			return decodeResponse(response, walletEnvelopeSchema, path).wallet
		} catch (error) {
			if (error instanceof ApiError && error.isNotFound) return null
			throw error
		}
	}
}
