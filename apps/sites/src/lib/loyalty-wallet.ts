import {
	type LoyaltyWallet,
	type LoyaltyWalletEntry,
	type LoyaltyWalletReferral,
	type LoyaltyWalletRedemption,
	type LoyaltyWalletReward,
} from '@repo/common/loyalty'
import { tenantFetch } from '~/lib/client-auth'

/**
 * Browser side of the customer loyalty wallet. Every call goes straight from
 * the visitor's browser to the regional tenant-api with the customer's own
 * token (see `docs/loyalty.md`); Sites never proxies it, because balances and
 * history are customer data that must stay in their region.
 */

export type WalletResult<T> =
	| { kind: 'ok'; data: T }
	/** 401 after a refresh: the session ended. */
	| { kind: 'signed_out' }
	/** The organization has loyalty off, or the node cannot confirm it. */
	| { kind: 'unavailable'; status: number }
	| { kind: 'error'; status: number; code: string | null }

async function read<T>(
	path: string,
	init: RequestInit | undefined,
	pick: (body: Record<string, unknown>) => T | null,
): Promise<WalletResult<T>> {
	const res = await tenantFetch(path, init)
	if (res.status === 401) return { kind: 'signed_out' }
	const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
	const code = typeof body.error === 'string' ? body.error : null
	if (code === 'loyalty_unavailable')
		return { kind: 'unavailable', status: res.status }
	if (!res.ok) return { kind: 'error', status: res.status, code }
	const data = pick(body)
	return data === null
		? { kind: 'error', status: res.status, code: null }
		: { kind: 'ok', data }
}

export function loadWallet() {
	return read<LoyaltyWallet>('/loyalty/wallet', undefined, (body) =>
		body.wallet && typeof body.wallet === 'object'
			? (body.wallet as LoyaltyWallet)
			: null,
	)
}

export function loadRewards() {
	return read<LoyaltyWalletReward[]>('/loyalty/rewards', undefined, (body) =>
		Array.isArray(body.rewards)
			? (body.rewards as LoyaltyWalletReward[])
			: null,
	)
}

export function loadHistory(page: number) {
	const safePage = Number.isSafeInteger(page) && page >= 1 ? page : 1
	return read<{ entries: LoyaltyWalletEntry[]; total: number; limit: number }>(
		`/loyalty/history?page=${safePage}`,
		undefined,
		(body) =>
			Array.isArray(body.entries) &&
			typeof body.total === 'number' &&
			typeof body.limit === 'number'
				? {
						entries: body.entries as LoyaltyWalletEntry[],
						total: body.total,
						limit: body.limit,
					}
				: null,
	)
}

export function loadReferral() {
	return read<LoyaltyWalletReferral>('/loyalty/referral', undefined, (body) =>
		body.referral && typeof body.referral === 'object'
			? (body.referral as LoyaltyWalletReferral)
			: null,
	)
}

/** Enters a friend's share code. The server checks it; nothing is paid until the first earn. */
export function claimReferral(code: string) {
	return read<{ refereePoints: number }>(
		'/loyalty/referral/claim',
		{ method: 'POST', body: JSON.stringify({ code }) },
		(body) =>
			body.claimed === true && typeof body.refereePoints === 'number'
				? { refereePoints: body.refereePoints }
				: null,
	)
}

const REFERRAL_STORAGE_KEY = 'loyalty_referral_code'
/** Same alphabet and length as the server's share codes. */
const REFERRAL_CODE_SHAPE = /^[2-9A-HJKMNP-Z]{8}$/

/** Upper-cases and drops spaces and dashes, like the server does. */
export function cleanReferralCode(raw: string): string {
	const typed = raw.replace(/[\s-]/g, '')
	// Only plain letters and digits are upper-cased (`ß` would become `SS`);
	// anything else goes to the server as typed, which refuses it.
	return /^[A-Za-z0-9]*$/.test(typed) ? typed.toUpperCase() : typed
}

/**
 * A share link carries `?ref=CODE`. The friend may have to sign in first, so a
 * code that looks right is kept for this tab (sessionStorage, never sent
 * anywhere on its own) until it is used. Returns the code to prefill, if any.
 */
export function captureReferralCode(
	search: string,
	store: Pick<Storage, 'getItem' | 'setItem'> | null,
): string | null {
	let fromLink: string | null = null
	try {
		const raw = new URLSearchParams(search).get('ref')
		const code = raw ? cleanReferralCode(raw) : ''
		if (REFERRAL_CODE_SHAPE.test(code)) fromLink = code
	} catch {
		fromLink = null
	}
	try {
		if (fromLink) {
			store?.setItem(REFERRAL_STORAGE_KEY, fromLink)
			return fromLink
		}
		const kept = store?.getItem(REFERRAL_STORAGE_KEY) ?? null
		return kept && REFERRAL_CODE_SHAPE.test(kept) ? kept : null
	} catch {
		return fromLink
	}
}

/** True when the tab's store really holds this code (writes can fail silently in private mode). */
export function referralCodeIsStored(
	store: Pick<Storage, 'getItem'> | null,
	code: string,
): boolean {
	try {
		return store?.getItem(REFERRAL_STORAGE_KEY) === code
	} catch {
		return false
	}
}

export function forgetReferralCode(store: Pick<Storage, 'removeItem'> | null) {
	try {
		store?.removeItem(REFERRAL_STORAGE_KEY)
	} catch {
		// Nothing to clean.
	}
}

export type ReferralErrorKey =
	'invalid' | 'self' | 'already' | 'notNew' | 'off' | 'limited' | 'generic'

export function referralErrorKey(
	status: number,
	code: string | null,
): ReferralErrorKey {
	if (status === 429) return 'limited'
	switch (code) {
		case 'referral_code_invalid':
		case 'invalid_request':
			return 'invalid'
		case 'referral_self':
			return 'self'
		case 'referral_already_claimed':
			return 'already'
		case 'referral_not_new':
			return 'notNew'
		case 'referral_off':
		case 'program_inactive':
			return 'off'
		default:
			return 'generic'
	}
}

type Settled = { redemption: LoyaltyWalletRedemption; balance: number }

function pickSettled(body: Record<string, unknown>): Settled | null {
	return body.redemption &&
		typeof body.redemption === 'object' &&
		typeof body.balance === 'number'
		? {
				redemption: body.redemption as LoyaltyWalletRedemption,
				balance: body.balance,
			}
		: null
}

export function claimReward(rewardId: string, idempotencyKey: string) {
	return read<Settled>(
		'/loyalty/redemptions',
		{ method: 'POST', body: JSON.stringify({ rewardId, idempotencyKey }) },
		pickSettled,
	)
}

export function cancelClaim(redemptionId: string) {
	return read<Settled>(
		`/loyalty/redemptions/${encodeURIComponent(redemptionId)}/cancel`,
		{ method: 'POST' },
		pickSettled,
	)
}

type KeyStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** A key nobody used for this long is not a lost response any more. */
const KEY_TTL_MS = 10 * 60 * 1000

/**
 * One idempotency key per claim attempt. A retry after a dropped connection
 * (or a page reload, when a store is given) reuses the key, so the same claim
 * can never hold points twice; once the server has given a definite answer the
 * next click starts a new claim. The store is `sessionStorage`; `scope` names
 * the organization and customer so one person's key is never another's.
 */
export function createClaimKeys(
	makeKey: () => string = defaultKey,
	store: KeyStore | null = null,
	scope = '',
	now: () => number = Date.now,
) {
	const pending = new Map<string, string>()
	const storeKey = (rewardId: string) => `loyalty_claim:${scope}:${rewardId}`
	function stored(rewardId: string): string | null {
		if (!store) return null
		try {
			const raw = store.getItem(storeKey(rewardId))
			if (!raw) return null
			const parsed = JSON.parse(raw) as { key?: unknown; at?: unknown }
			if (
				typeof parsed.key === 'string' &&
				typeof parsed.at === 'number' &&
				now() - parsed.at < KEY_TTL_MS
			) {
				return parsed.key
			}
			store.removeItem(storeKey(rewardId))
		} catch {
			// Unreadable: start a new claim key.
		}
		return null
	}
	return {
		keyFor(rewardId: string) {
			let key = pending.get(rewardId) ?? stored(rewardId)
			if (!key) key = makeKey()
			pending.set(rewardId, key)
			try {
				store?.setItem(storeKey(rewardId), JSON.stringify({ key, at: now() }))
			} catch {
				// Private mode: the in-memory key still covers retries on this page.
			}
			return key
		},
		settle(rewardId: string) {
			pending.delete(rewardId)
			try {
				store?.removeItem(storeKey(rewardId))
			} catch {
				// Nothing to clean.
			}
		},
	}
}

function defaultKey() {
	return `claim-${globalThis.crypto.randomUUID()}`
}

/** Label keys the page provides; server codes map onto them. */
export type WalletErrorKey =
	'insufficient' | 'paused' | 'gone' | 'tooMany' | 'decided' | 'generic'

export function walletErrorKey(code: string | null): WalletErrorKey {
	switch (code) {
		case 'insufficient_balance':
			return 'insufficient'
		case 'program_inactive':
			return 'paused'
		case 'reward_archived':
		case 'reward_not_found':
			return 'gone'
		case 'too_many_holds':
			return 'tooMany'
		case 'redemption_decided':
		case 'redemption_not_found':
			return 'decided'
		default:
			return 'generic'
	}
}

/** True when the server gave a definite answer, so the claim key is spent. */
export function isDefinitive(result: WalletResult<unknown>): boolean {
	return (
		result.kind === 'ok' ||
		// 404 is a confirmed flag-off; 503 means the node could not tell.
		(result.kind === 'unavailable' && result.status === 404) ||
		(result.kind === 'error' &&
			result.status >= 400 &&
			result.status < 500 &&
			// Not processed, or unsure: a retry must reuse the key.
			result.status !== 408 &&
			result.status !== 429)
	)
}

/** Replaces `{name}` tokens in a translated template. Unknown tokens stay as written. */
export function fillTemplate(
	template: string,
	values: Record<string, string>,
): string {
	return template.replace(/\{([A-Za-z]+)\}/g, (token, name: string) =>
		Object.prototype.hasOwnProperty.call(values, name) ? values[name]! : token,
	)
}

/** 15000 basis points shown as "1.5". */
export function formatMultiplier(bp: number, locale: string): string {
	try {
		return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
			bp / 10_000,
		)
	} catch {
		return String(bp / 10_000)
	}
}

export function formatDay(atMs: number, locale: string): string {
	try {
		return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
			new Date(atMs),
		)
	} catch {
		return new Date(atMs).toISOString().slice(0, 10)
	}
}

export function formatPoints(value: number, locale: string): string {
	try {
		return new Intl.NumberFormat(locale).format(value)
	} catch {
		return String(value)
	}
}

/**
 * Merges history pages into the server's ordering (newest first, ties by id
 * descending), dropping repeats. Used for both a refresh and "Show more", so a
 * late page of new entries never lands below older ones.
 */
export function mergeEntries(
	current: LoyaltyWalletEntry[],
	incoming: LoyaltyWalletEntry[],
): LoyaltyWalletEntry[] {
	const byId = new Map<string, LoyaltyWalletEntry>()
	for (const entry of [...current, ...incoming]) byId.set(entry.id, entry)
	return [...byId.values()].sort(
		(a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1),
	)
}
