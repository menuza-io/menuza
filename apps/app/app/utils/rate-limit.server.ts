import { createId } from '@paralleldrive/cuid2'
import {
	and,
	asc,
	count,
	db,
	eq,
	gte,
	lt,
	RateLimitEntry,
	sql,
} from '@repo/database'

/**
 * Rate limiting utility for MCP OAuth endpoints
 * Implements sliding window rate limiting with database persistence
 */

export interface RateLimitConfig {
	/**
	 * Unique namespace for this specific rate-limit rule. Required so that
	 * unrelated rules (e.g. MCP token vs. forgot-password vs. translate)
	 * never share the same underlying rows for the same `RateLimitKey`
	 * `type`/`value` pair (most commonly an IP address), which would let a
	 * burst against one endpoint eat into - or reset - another endpoint's
	 * budget.
	 */
	scope: string
	maxRequests: number
	windowMs: number // Time window in milliseconds
}

export interface RateLimitKey {
	type: 'user' | 'ip' | 'token' | 'org'
	value: string
}

// Rate limit configurations
// Development mode: much higher limits for testing
const isDev = process.env.NODE_ENV === 'development'

export const RATE_LIMITS = {
	authorization: {
		scope: 'mcp-authorization',
		maxRequests: isDev ? 1000 : 10,
		windowMs: 60 * 60 * 1000, // 1 hour
	},
	token: {
		scope: 'mcp-token',
		maxRequests: isDev ? 1000 : 20,
		windowMs: 60 * 60 * 1000, // 1 hour
	},
	// Explicit SSE connection limit (separate from token limits)
	sseConnection: {
		scope: 'mcp-sse-connection',
		maxRequests: isDev ? 1000 : 100,
		windowMs: 60 * 60 * 1000, // 1 hour
	},
	toolInvocation: {
		scope: 'mcp-tool-invocation',
		maxRequests: isDev ? 10000 : 1000,
		windowMs: 60 * 60 * 1000, // 1 hour
	},
} satisfies Record<string, RateLimitConfig>

/**
 * Shared rate limit for the public Sites read endpoints (by slug, by page,
 * and by host - see apps/app/app/routes/resources+/sites*.ts). These are
 * all part of the same public content surface, so they intentionally share
 * one IP-keyed bucket; defining the config once here (rather than
 * duplicating it per file) guarantees every caller uses the exact same,
 * correctly-scoped limit.
 */
export const PUBLIC_SITE_RATE_LIMIT: RateLimitConfig = {
	scope: 'sites-public',
	maxRequests: process.env.NODE_ENV === 'development' ? 1000 : 100,
	windowMs: 60 * 1000, // 1 minute
}

/**
 * Browser-initiated hosted checkout creation for restaurant orders
 * (`/resources/sites/order/checkout`). Each attempt reaches out to the regional
 * tenant service and a payment provider, so the per-IP budget is tighter than
 * the public read surface.
 */
export const RESTAURANT_ORDER_CHECKOUT_RATE_LIMIT: RateLimitConfig = {
	scope: 'restaurant-order-checkout',
	maxRequests: isDev ? 1000 : 10,
	windowMs: 60 * 1000, // 1 minute
}

/**
 * Browser polling of an order's payment status after the hosted checkout
 * redirect. Polling loops hit this every few seconds per customer.
 */
export const RESTAURANT_ORDER_STATUS_RATE_LIMIT: RateLimitConfig = {
	scope: 'restaurant-order-status',
	maxRequests: isDev ? 1000 : 60,
	windowMs: 60 * 1000, // 1 minute
}

/**
 * Shop checkout creation, separate from the shared public-page IP bucket and
 * keyed by the resolved organization id. The per-IP bucket stays the tight
 * control. This ceiling is high enough that one client cannot lock the shop
 * out, and unknown shops never create a row.
 */
export const SHOP_CHECKOUT_RATE_LIMIT: RateLimitConfig = {
	scope: 'shop-checkout',
	maxRequests: process.env.NODE_ENV === 'development' ? 1000 : 300,
	windowMs: 60 * 1000,
}

// Caps guesses against a single emailed/2FA code regardless of source IP, so a
// botnet cannot spread guesses across addresses to dodge the per-IP limiter.
export const VERIFICATION_CODE_ATTEMPT_RATE_LIMIT: RateLimitConfig = {
	scope: 'verification-code-attempts',
	maxRequests: isDev ? 1000 : 10,
	windowMs: 15 * 60 * 1000,
}

/**
 * Password reset requests (web form and mobile API): three an hour per client
 * address. DB-backed so it holds across Workers isolates.
 */
export const FORGOT_PASSWORD_RATE_LIMIT: RateLimitConfig = {
	scope: 'auth-forgot-password',
	maxRequests: process.env.NODE_ENV !== 'production' ? 1000 : 3,
	windowMs: 60 * 60 * 1000,
}

/**
 * Sending a code to an address again (#346): once a minute per address and
 * kind, whether or not the address has an account (the limit never depends on
 * it, so hitting it reveals nothing), and ten an hour per client address.
 */
export const RESEND_CODE_ADDRESS_RATE_LIMIT: RateLimitConfig = {
	scope: 'auth-resend-code-address',
	maxRequests: isDev ? 1000 : 1,
	windowMs: 60 * 1000,
}
export const RESEND_CODE_IP_RATE_LIMIT: RateLimitConfig = {
	scope: 'auth-resend-code-ip',
	maxRequests: isDev ? 1000 : 10,
	windowMs: 60 * 60 * 1000,
}
export const RESEND_CODE_COOLDOWN_SECONDS = 60

/**
 * Retry payment on a past-due subscription (#237): one try a minute per
 * organization, so a double click or a stream of clicks cannot hammer the card.
 */
export const BILLING_RETRY_RATE_LIMIT: RateLimitConfig = {
	scope: 'billing-retry-payment',
	maxRequests: 1,
	windowMs: 60 * 1000,
}

export const SHOP_CONNECT_ONBOARDING_RATE_LIMIT: RateLimitConfig = {
	scope: 'shop-connect-onboarding',
	maxRequests: isDev ? 10 : 1,
	windowMs: 30 * 1000,
}

export const ORGANIZATION_INVITE_RATE_LIMIT: RateLimitConfig = {
	scope: 'org-send-invitations',
	maxRequests: isDev ? 1000 : 20,
	windowMs: 60 * 60 * 1000, // 1 hour
}

/** Ratings on assistant answers (#321): a change of mind is fine, a script is not. */
export const ASSISTANT_FEEDBACK_RATE_LIMIT: RateLimitConfig = {
	scope: 'assistant-feedback',
	maxRequests: isDev ? 1000 : 120,
	windowMs: 60 * 60 * 1000, // 1 hour
}

/** Speech to text for the assistant's microphone (#320): each request bills a speech model. */
export const ASSISTANT_SPEECH_RATE_LIMIT: RateLimitConfig = {
	scope: 'assistant-speech',
	maxRequests: isDev ? 1000 : 30,
	windowMs: 10 * 60 * 1000, // 10 minutes
}

// Each browser test call bills speech and LLM minutes.
export const PHONE_AGENT_TEST_CALL_RATE_LIMIT: RateLimitConfig = {
	scope: 'phone-agent-test-call',
	maxRequests: isDev ? 100 : 10,
	windowMs: 60 * 60 * 1000, // 1 hour
}

// Each send costs an SMS or a voice call; tenant-api also caps 5/hour per phone.
export const PHONE_LINE_VERIFICATION_SEND_RATE_LIMIT: RateLimitConfig = {
	scope: 'phone-agent-line-verification-send',
	maxRequests: isDev ? 100 : 5,
	windowMs: 60 * 60 * 1000, // 1 hour
}

// Each change-email request sends mail to an address the requester typed, so cap
// it per user and per recipient (a victim's inbox must not be a mail target).
export const CHANGE_EMAIL_USER_RATE_LIMIT: RateLimitConfig = {
	scope: 'change-email-user',
	maxRequests: isDev ? 100 : 5,
	windowMs: 60 * 60 * 1000, // 1 hour
}

export const CHANGE_EMAIL_RECIPIENT_RATE_LIMIT: RateLimitConfig = {
	scope: 'change-email-recipient',
	maxRequests: isDev ? 100 : 3,
	windowMs: 60 * 60 * 1000, // 1 hour
}

/**
 * AI marketing drafts (#155): each draft or rewrite is a model call. 20 per
 * operator per hour and 200 per organization per day (`ai_draft_limit`).
 */
export const AI_DRAFT_OPERATOR_RATE_LIMIT: RateLimitConfig = {
	scope: 'ai-marketing-draft-operator',
	maxRequests: 20,
	windowMs: 60 * 60 * 1000, // 1 hour
}

export const AI_DRAFT_ORGANIZATION_RATE_LIMIT: RateLimitConfig = {
	scope: 'ai-marketing-draft-organization',
	maxRequests: 200,
	windowMs: 24 * 60 * 60 * 1000, // 1 day
}

export const AI_REQUEST_RATE_LIMIT: RateLimitConfig = {
	scope: 'ai-request',
	maxRequests: isDev ? 1000 : 30,
	windowMs: 60 * 60 * 1000,
}

/**
 * Support requests (#233): a member's Contact support and Report a problem
 * sends. Per member, so one account cannot flood support, and a reply is
 * counted separately (a conversation is not a flood).
 */
export const SUPPORT_REQUEST_RATE_LIMIT: RateLimitConfig = {
	scope: 'support-request',
	maxRequests: isDev ? 1000 : 5,
	windowMs: 60 * 60 * 1000, // 1 hour
}

export const SUPPORT_REPLY_RATE_LIMIT: RateLimitConfig = {
	scope: 'support-reply',
	maxRequests: isDev ? 1000 : 20,
	windowMs: 60 * 60 * 1000, // 1 hour
}

/** A support member's resend of a sign-in code to one operator (#246). */
export const SIGN_IN_HELP_RESEND_RATE_LIMIT: RateLimitConfig = {
	scope: 'sign-in-help-resend',
	maxRequests: isDev ? 1000 : 3,
	windowMs: 60 * 60 * 1000, // 1 hour
}

/** Opening the caller-verification card makes a new code each time (#291). */
export const SUPPORT_VERIFICATION_REVEAL_RATE_LIMIT: RateLimitConfig = {
	scope: 'support-verification-reveal',
	maxRequests: isDev ? 1000 : 10,
	windowMs: 60 * 60 * 1000, // 1 hour
}

export const PHONE_LINE_VERIFICATION_CHECK_RATE_LIMIT: RateLimitConfig = {
	scope: 'phone-agent-line-verification-check',
	maxRequests: isDev ? 1000 : 20,
	windowMs: 60 * 60 * 1000, // 1 hour
}

/**
 * Any authenticated member with menu write access could otherwise issue an
 * unbounded number of mutations (each of which also purges the site KV cache)
 * or a mass-reorder request. A per-user sliding window keeps legitimate editing
 * snappy while bounding amplification.
 */
export const MENU_MUTATION_RATE_LIMIT: RateLimitConfig = {
	scope: 'menu-mutations',
	maxRequests: isDev ? 10000 : 300,
	windowMs: 60 * 1000, // 1 minute
}

/**
 * AI menu import (#73): each import fetches a website or sends a file to the
 * model. Capped per organization (10/day) and per user (3/hour).
 */
export const MENU_IMPORT_ORGANIZATION_RATE_LIMIT: RateLimitConfig = {
	scope: 'menu-import-organization',
	maxRequests: 10,
	windowMs: 24 * 60 * 60 * 1000, // 1 day
}

export const MENU_IMPORT_USER_RATE_LIMIT: RateLimitConfig = {
	scope: 'menu-import-user',
	maxRequests: 3,
	windowMs: 60 * 60 * 1000, // 1 hour
}

/**
 * Check if a request should be rate limited.
 *
 * Sliding window with database persistence. The allow decision is one atomic
 * SQL statement (`INSERT ... SELECT ... WHERE (count in window) < max`), so
 * concurrent callers in different Workers isolates or processes can never
 * both observe the same pre-insert count: SQLite runs each statement
 * serially, and only an inserted row means "allowed".
 */
export async function checkRateLimit(
	key: RateLimitKey,
	config: RateLimitConfig,
): Promise<{
	allowed: boolean
	remaining: number
	resetAt: Date
}> {
	const now = new Date()
	const windowStart = new Date(now.getTime() - config.windowMs)

	// Namespace the key by rule so unrelated rate limiters never share
	// rows, even when their `type`/`value` pairs are otherwise identical.
	const keyId = `${config.scope}:${key.type}:${key.value}`

	try {
		// Clean up old entries outside the window. Not part of the decision:
		// the count below only looks inside the window.
		await db
			.delete(RateLimitEntry)
			.where(
				and(
					eq(RateLimitEntry.keyId, keyId),
					lt(RateLimitEntry.createdAt, windowStart),
				),
			)

		const inserted = await db.all<{ id: string }>(sql`
			INSERT INTO "RateLimitEntry" ("id", "keyId", "keyType", "keyValue", "createdAt")
			SELECT ${createId()}, ${keyId}, ${key.type}, ${key.value}, ${now.getTime()}
			WHERE (
				SELECT count(*) FROM "RateLimitEntry"
				WHERE "keyId" = ${keyId} AND "createdAt" >= ${windowStart.getTime()}
			) < ${config.maxRequests}
			RETURNING "id"
		`)
		const allowed = inserted.length > 0

		// Count requests in the current window (including this one if allowed)
		const [countRow] = await db
			.select({ value: count() })
			.from(RateLimitEntry)
			.where(
				and(
					eq(RateLimitEntry.keyId, keyId),
					gte(RateLimitEntry.createdAt, windowStart),
				),
			)
		const requestCount = countRow?.value ?? 0

		// The reset time is when the *oldest* surviving entry ages out of
		// the window - not `windowStart + windowMs`, which always equals
		// `now` and would report an immediate reset even while a 429 is
		// still in effect.
		const [oldestRow] = await db
			.select({ createdAt: RateLimitEntry.createdAt })
			.from(RateLimitEntry)
			.where(
				and(
					eq(RateLimitEntry.keyId, keyId),
					gte(RateLimitEntry.createdAt, windowStart),
				),
			)
			.orderBy(asc(RateLimitEntry.createdAt))
			.limit(1)

		const remaining = allowed
			? Math.max(0, config.maxRequests - requestCount)
			: 0
		const resetAt = oldestRow
			? new Date(oldestRow.createdAt.getTime() + config.windowMs)
			: new Date(now.getTime() + config.windowMs)

		return { allowed, remaining, resetAt }
	} catch (error) {
		// SECURITY: Fail closed - deny request when rate limiting is unavailable
		// This prevents brute force attacks during database outages
		console.error('Rate limit check failed:', error)
		return {
			allowed: false,
			remaining: 0,
			resetAt: new Date(now.getTime() + 60000), // Retry in 1 minute
		}
	}
}

/**
 * Create a rate limit error response
 */
export function createRateLimitResponse(resetAt: Date) {
	const retryAfter = Math.max(
		0,
		Math.ceil((resetAt.getTime() - Date.now()) / 1000),
	)

	return Response.json(
		{
			error: 'rate_limit_exceeded',
			error_description: 'Too many requests. Please try again later.',
			retry_after: retryAfter,
		},
		{
			status: 429,
			headers: {
				'Retry-After': retryAfter.toString(),
				'X-RateLimit-Reset': resetAt.toISOString(),
			},
		},
	)
}
