import {
	LOYALTY_WALLET_PAGE_SIZE,
	loyaltyReferralClaimSchema,
	loyaltyRedeemSchema,
} from '@repo/common/loyalty'
import { Hono } from 'hono'
import { isLoyaltyEnabled } from '../lib/loyalty-flag.ts'
import { rateLimit, rateLimitByKey } from '../lib/rate-limit.ts'
import {
	claimReferral,
	readReferralCard,
} from '../services/loyalty-referral-service.ts'
import {
	decideRedemption,
	redeemReward,
} from '../services/loyalty-rewards-service.ts'
import {
	listWalletRewards,
	readWallet,
	readWalletHistory,
	toWalletRedemption,
} from '../services/loyalty-wallet-service.ts'
import { authenticateCustomer } from './auth.ts'

/**
 * `/loyalty` (slice 4): the signed-in customer's own points wallet, called by
 * the browser (Sites) or the customer app directly, never through a proxy:
 * balances and history are customer data and stay in this region.
 *
 * - The customer id comes from the verified access token only. No route takes a
 *   customer id, so one customer cannot name another; a redemption id that is
 *   not theirs answers 404, the same as one that does not exist.
 * - `loyalty.enabled` is a control-plane flag read through the App
 *   (`lib/loyalty-flag.ts`, cached a minute). Off answers 404
 *   `loyalty_unavailable`; a flag that cannot be confirmed answers 503.
 * - Answers carry no name, phone or customer id, and are `private, no-store`.
 * - A member redemption is a hold the operator then confirms or cancels (see
 *   `docs/loyalty.md`); the customer may cancel a hold they started while it
 *   is still held (not one staff placed for them).
 */
export const loyaltyCustomerRoutes = new Hono()

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const ID = /^[A-Za-z0-9_-]{1,64}$/

const readLimit = rateLimit('customer-loyalty-read', {
	windowMs: 60 * 1000,
	maxRequests: 600,
})
const writeLimit = rateLimit('customer-loyalty-write', {
	windowMs: 60 * 1000,
	maxRequests: 120,
})

// Entering a share code is the one guessable action: a handful per hour per
// customer, and a bounded number per address before the token is even read.
const claimLimit = rateLimit('customer-loyalty-referral-claim', {
	windowMs: 60 * 60 * 1000,
	maxRequests: 60,
})
const CUSTOMER_CLAIM = { windowMs: 60 * 60 * 1000, maxRequests: 10 }

// The per-address limits above are a generous pre-auth guard (shared store
// Wi-Fi puts many customers behind one address); these are the real per-customer
// ceilings, applied after the token is verified.
const CUSTOMER_READ = { windowMs: 60 * 1000, maxRequests: 120 }
const CUSTOMER_WRITE = { windowMs: 60 * 1000, maxRequests: 20 }

async function authenticate(
	c: Parameters<typeof authenticateCustomer>[0],
	kind: 'read' | 'write' = 'read',
) {
	let auth: Awaited<ReturnType<typeof authenticateCustomer>>
	try {
		auth = await authenticateCustomer(c)
	} catch (response) {
		return response as Response
	}
	const limited = rateLimitByKey(
		`customer-loyalty-${kind}`,
		auth.customerId,
		kind === 'write' ? CUSTOMER_WRITE : CUSTOMER_READ,
	)
	if (limited.limited) {
		return c.json({ error: 'rate_limited' }, 429, {
			...NO_STORE,
			'Retry-After': String(limited.retryAfter),
		})
	}
	const enabled = await isLoyaltyEnabled(auth.orgId)
	if (enabled === null) {
		return c.json({ error: 'loyalty_unavailable' }, 503, NO_STORE)
	}
	if (!enabled) return c.json({ error: 'loyalty_unavailable' }, 404, NO_STORE)
	return auth
}

loyaltyCustomerRoutes.get('/wallet', readLimit, async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const result = await readWallet(auth.db, auth.customerId)
	if (!result.ok) return c.json({ error: result.code }, result.status, NO_STORE)
	return c.json({ wallet: result.value }, 200, NO_STORE)
})

loyaltyCustomerRoutes.get('/history', readLimit, async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const page = Math.min(
		10_000,
		Math.max(1, Number.parseInt(c.req.query('page') ?? '1', 10) || 1),
	)
	const result = await readWalletHistory(auth.db, auth.customerId, {
		page,
		limit: LOYALTY_WALLET_PAGE_SIZE,
	})
	return c.json(
		{ ...result, page, limit: LOYALTY_WALLET_PAGE_SIZE },
		200,
		NO_STORE,
	)
})

loyaltyCustomerRoutes.get('/rewards', readLimit, async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	return c.json({ rewards: await listWalletRewards(auth.db) }, 200, NO_STORE)
})

/**
 * Holds the points of a reward for the signed-in customer. The idempotency key
 * is the client's, namespaced by customer here, so two customers can never
 * collide on a key and a replay always means the same person.
 */
loyaltyCustomerRoutes.post('/redemptions', writeLimit, async (c) => {
	const auth = await authenticate(c, 'write')
	if (auth instanceof Response) return auth
	const parsed = loyaltyRedeemSchema.safeParse(
		await c.req.json().catch(() => null),
	)
	if (!parsed.success) {
		return c.json({ error: 'invalid_request' }, 400, NO_STORE)
	}
	const result = await redeemReward(auth.db, {
		customerId: auth.customerId,
		rewardId: parsed.data.rewardId,
		idempotencyKey: `member:${auth.customerId}:${parsed.data.idempotencyKey}`,
		initiator: 'member',
		actor: `customer:${auth.customerId}`,
		now: Date.now(),
	})
	if (!result.ok) return c.json({ error: result.code }, result.status, NO_STORE)
	const { redemption, balance, replayed } = result.value
	return c.json(
		{ redemption: toWalletRedemption(redemption), balance, replayed },
		replayed ? 200 : 201,
		NO_STORE,
	)
})

/** Cancels the customer's own held redemption; the points come back once. */
loyaltyCustomerRoutes.post(
	'/redemptions/:redemptionId/cancel',
	writeLimit,
	async (c) => {
		const auth = await authenticate(c, 'write')
		if (auth instanceof Response) return auth
		const redemptionId = c.req.param('redemptionId') ?? ''
		if (!ID.test(redemptionId)) {
			return c.json({ error: 'invalid_request' }, 400, NO_STORE)
		}
		const result = await decideRedemption(auth.db, {
			redemptionId,
			decision: 'cancel',
			customerId: auth.customerId,
			initiator: 'member',
			actor: `customer:${auth.customerId}`,
			now: Date.now(),
		})
		if (!result.ok) {
			return c.json({ error: result.code }, result.status, NO_STORE)
		}
		const { redemption, balance, replayed } = result.value
		return c.json(
			{ redemption: toWalletRedemption(redemption), balance, replayed },
			200,
			NO_STORE,
		)
	},
)

/**
 * The customer's own referral card: their share code (made on first use), the
 * bonus on offer and counts of friends. Nothing names the friends.
 */
loyaltyCustomerRoutes.get('/referral', readLimit, async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const result = await readReferralCard(auth.db, auth.customerId, Date.now())
	if (!result.ok) return c.json({ error: result.code }, result.status, NO_STORE)
	return c.json({ referral: result.value }, 200, NO_STORE)
})

/**
 * Enters a friend's share code, once. The bonus is not paid here: it is paid
 * when this customer first earns points. The answer says nothing about who
 * owns the code.
 */
loyaltyCustomerRoutes.post('/referral/claim', claimLimit, async (c) => {
	const auth = await authenticate(c, 'write')
	if (auth instanceof Response) return auth
	const limited = rateLimitByKey(
		'customer-loyalty-referral-claim',
		auth.customerId,
		CUSTOMER_CLAIM,
	)
	if (limited.limited) {
		return c.json({ error: 'rate_limited' }, 429, {
			...NO_STORE,
			'Retry-After': String(limited.retryAfter),
		})
	}
	const parsed = loyaltyReferralClaimSchema.safeParse(
		await c.req.json().catch(() => null),
	)
	if (!parsed.success) {
		return c.json({ error: 'invalid_request' }, 400, NO_STORE)
	}
	const result = await claimReferral(auth.db, {
		customerId: auth.customerId,
		code: parsed.data.code,
		now: Date.now(),
	})
	if (!result.ok) return c.json({ error: result.code }, result.status, NO_STORE)
	return c.json(
		{ claimed: true, refereePoints: result.value.refereePoints },
		result.value.replayed ? 200 : 201,
		NO_STORE,
	)
})
