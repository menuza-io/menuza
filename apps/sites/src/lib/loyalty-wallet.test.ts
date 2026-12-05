import { describe, expect, it, vi } from 'vitest'

import {
	cancelClaim,
	captureReferralCode,
	claimReferral,
	claimReward,
	cleanReferralCode,
	forgetReferralCode,
	referralCodeIsStored,
	loadReferral,
	referralErrorKey,
	createClaimKeys,
	fillTemplate,
	formatDay,
	formatMultiplier,
	formatPoints,
	isDefinitive,
	loadHistory,
	loadWallet,
	mergeEntries,
	walletErrorKey,
} from './loyalty-wallet.ts'

const fetchMock = vi.fn()

function json(status: number, body: unknown) {
	return new Response(JSON.stringify(body), { status })
}

function signedInPage() {
	fetchMock.mockReset()
	vi.stubGlobal('localStorage', {
		getItem: (key: string) =>
			key === 'tenant_access_token' ? 'h.e30.s' : null,
		setItem: () => {},
		removeItem: () => {},
	})
	vi.stubGlobal('document', {
		documentElement: { dataset: { tenantApiUrl: 'https://tenant.test' } },
	})
	vi.stubGlobal('navigator', {})
	vi.stubGlobal('fetch', fetchMock)
	return {
		[Symbol.dispose]() {
			vi.unstubAllGlobals()
		},
	}
}

describe('loyalty wallet client', () => {
	it('calls the regional tenant-api directly with the customer token', async () => {
		using ignoredPage = signedInPage()
		fetchMock.mockResolvedValue(
			json(200, { wallet: { balance: 5, redemptions: [] } }),
		)
		const result = await loadWallet()
		expect(result).toMatchObject({ kind: 'ok', data: { balance: 5 } })
		const [url, init] = fetchMock.mock.calls[0]!
		expect(url).toBe('https://tenant.test/loyalty/wallet')
		expect(new Headers(init.headers).get('Authorization')).toBe(
			'Bearer h.e30.s',
		)
	})

	it('separates a signed-out session, a flag that is off and other errors', async () => {
		using ignoredPage = signedInPage()
		fetchMock.mockResolvedValueOnce(json(401, {}))
		expect((await loadWallet()).kind).toBe('signed_out')
		fetchMock.mockResolvedValueOnce(json(404, { error: 'loyalty_unavailable' }))
		expect(await loadWallet()).toEqual({ kind: 'unavailable', status: 404 })
		fetchMock.mockResolvedValueOnce(json(503, { error: 'loyalty_unavailable' }))
		expect((await loadWallet()).kind).toBe('unavailable')
		fetchMock.mockResolvedValueOnce(json(500, {}))
		expect(await loadWallet()).toEqual({
			kind: 'error',
			status: 500,
			code: null,
		})
		fetchMock.mockResolvedValueOnce(json(200, { nope: true }))
		expect((await loadWallet()).kind).toBe('error')
	})

	it('sends only the reward and key to claim, and encodes the cancel id', async () => {
		using ignoredPage = signedInPage()
		fetchMock.mockResolvedValue(
			json(201, { redemption: { id: 'r1' }, balance: 4, replayed: false }),
		)
		await claimReward('reward-1', 'claim-key-12345')
		const [url, init] = fetchMock.mock.calls[0]!
		expect(url).toBe('https://tenant.test/loyalty/redemptions')
		expect(init.method).toBe('POST')
		expect(JSON.parse(init.body)).toEqual({
			rewardId: 'reward-1',
			idempotencyKey: 'claim-key-12345',
		})
		await cancelClaim('a/b?c')
		expect(fetchMock.mock.calls[1]![0]).toBe(
			'https://tenant.test/loyalty/redemptions/a%2Fb%3Fc/cancel',
		)
	})

	it('asks only for whole, positive history pages', async () => {
		using ignoredPage = signedInPage()
		fetchMock.mockResolvedValue(json(200, { entries: [], total: 0, limit: 20 }))
		await loadHistory(Number.NaN)
		await loadHistory(0)
		await loadHistory(2.5)
		await loadHistory(3)
		expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
			'https://tenant.test/loyalty/history?page=1',
			'https://tenant.test/loyalty/history?page=1',
			'https://tenant.test/loyalty/history?page=1',
			'https://tenant.test/loyalty/history?page=3',
		])
	})
})

describe('claim keys', () => {
	it('keeps one key per reward until the server has answered', () => {
		let n = 0
		const keys = createClaimKeys(() => `key-${++n}`)
		expect(keys.keyFor('a')).toBe('key-1')
		expect(keys.keyFor('a')).toBe('key-1')
		expect(keys.keyFor('b')).toBe('key-2')
		keys.settle('a')
		expect(keys.keyFor('a')).toBe('key-3')
	})

	it('treats only a definite answer as spending the key', () => {
		expect(isDefinitive({ kind: 'ok', data: 1 })).toBe(true)
		expect(isDefinitive({ kind: 'error', status: 409, code: null })).toBe(true)
		expect(isDefinitive({ kind: 'error', status: 500, code: null })).toBe(false)
		expect(isDefinitive({ kind: 'error', status: 429, code: null })).toBe(false)
		expect(isDefinitive({ kind: 'error', status: 408, code: null })).toBe(false)
		expect(isDefinitive({ kind: 'signed_out' })).toBe(false)
		expect(isDefinitive({ kind: 'unavailable', status: 404 })).toBe(true)
		expect(isDefinitive({ kind: 'unavailable', status: 503 })).toBe(false)
	})

	it('makes keys the server schema accepts', () => {
		const keys = createClaimKeys()
		expect(keys.keyFor('a')).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
	})
})

describe('claim keys across reloads', () => {
	function memoryStore() {
		const map = new Map<string, string>()
		return {
			getItem: (k: string) => map.get(k) ?? null,
			setItem: (k: string, v: string) => void map.set(k, v),
			removeItem: (k: string) => void map.delete(k),
		}
	}

	it('reuses an unresolved key after a reload, per customer', () => {
		const store = memoryStore()
		let n = 0
		const make = () => `key-${++n}`
		const first = createClaimKeys(make, store, 'org:sam')
		expect(first.keyFor('a')).toBe('key-1')
		const reloaded = createClaimKeys(make, store, 'org:sam')
		expect(reloaded.keyFor('a')).toBe('key-1')
		const other = createClaimKeys(make, store, 'org:alex')
		expect(other.keyFor('a')).toBe('key-2')
		reloaded.settle('a')
		expect(createClaimKeys(make, store, 'org:sam').keyFor('a')).toBe('key-3')
	})

	it('drops a stored key that is too old', () => {
		const store = memoryStore()
		let t = 0
		let n = 0
		const make = () => `key-${++n}`
		createClaimKeys(make, store, 's', () => t).keyFor('a')
		t = 11 * 60 * 1000
		expect(createClaimKeys(make, store, 's', () => t).keyFor('a')).toBe('key-2')
	})
})

describe('history merge', () => {
	const e = (id: string, createdAt: number) => ({
		id,
		createdAt,
		points: 1,
		balanceAfter: 1,
		type: 'earn' as const,
		reason: null,
	})
	it('keeps the server ordering and drops repeats', () => {
		const merged = mergeEntries(
			[e('b', 5), e('a', 3)],
			[e('c', 9), e('b', 5), e('z', 5)],
		)
		expect(merged.map((x) => x.id)).toEqual(['c', 'z', 'b', 'a'])
	})
})

describe('helpers', () => {
	it('maps server codes to messages', () => {
		expect(walletErrorKey('insufficient_balance')).toBe('insufficient')
		expect(walletErrorKey('program_inactive')).toBe('paused')
		expect(walletErrorKey('reward_archived')).toBe('gone')
		expect(walletErrorKey('too_many_holds')).toBe('tooMany')
		expect(walletErrorKey('redemption_decided')).toBe('decided')
		expect(walletErrorKey('anything_else')).toBe('generic')
		expect(walletErrorKey(null)).toBe('generic')
	})

	it('formats in the page locale and survives a bad one', () => {
		expect(formatPoints(1234567, 'en')).toBe('1,234,567')
		expect(formatPoints(12, 'not a locale!!')).toBe('12')
	})
})

describe('wallet text helpers', () => {
	it('fills known tokens and leaves unknown ones, without touching values', () => {
		expect(
			fillTemplate('{count} more {unit} to reach {tier}.', {
				count: '1,200',
				unit: 'points',
				tier: 'Gold {count}',
			}),
		).toBe('1,200 more points to reach Gold {count}.')
		expect(fillTemplate('Hi {other} {constructor}', { a: 'b' })).toBe(
			'Hi {other} {constructor}',
		)
	})

	it('formats a multiplier and a day', () => {
		expect(formatMultiplier(15_000, 'en')).toBe('1.5')
		expect(formatMultiplier(22_500, 'en')).toBe('2.25')
		expect(formatMultiplier(20_000, 'en')).toBe('2')
		expect(formatDay(Date.UTC(2026, 5, 5, 12), 'en')).toMatch(/2026/)
	})
})

describe('referral client', () => {
	it('loads the card and enters a code with the customer token, straight to the region', async () => {
		using ignoredPage = signedInPage()
		fetchMock.mockResolvedValueOnce(
			json(200, { referral: { enabled: true, code: 'ABCD2345' } }),
		)
		expect(await loadReferral()).toMatchObject({
			kind: 'ok',
			data: { code: 'ABCD2345' },
		})
		expect(fetchMock.mock.calls[0]![0]).toBe(
			'https://tenant.test/loyalty/referral',
		)
		fetchMock.mockResolvedValueOnce(
			json(201, { claimed: true, refereePoints: 20 }),
		)
		expect(await claimReferral('ABCD2345')).toEqual({
			kind: 'ok',
			data: { refereePoints: 20 },
		})
		const [url, init] = fetchMock.mock.calls[1]!
		expect(url).toBe('https://tenant.test/loyalty/referral/claim')
		expect(init.method).toBe('POST')
		expect(JSON.parse(init.body)).toEqual({ code: 'ABCD2345' })
		expect(new Headers(init.headers).get('Authorization')).toBe(
			'Bearer h.e30.s',
		)
	})

	it('reports refusals with their code and treats a missing body as an error', async () => {
		using ignoredPage = signedInPage()
		fetchMock.mockResolvedValueOnce(
			json(409, { error: 'referral_already_claimed' }),
		)
		expect(await claimReferral('ABCD2345')).toEqual({
			kind: 'error',
			status: 409,
			code: 'referral_already_claimed',
		})
		fetchMock.mockResolvedValueOnce(json(200, { claimed: false }))
		expect(await claimReferral('ABCD2345')).toMatchObject({ kind: 'error' })
		fetchMock.mockResolvedValueOnce(json(404, { error: 'loyalty_unavailable' }))
		expect(await loadReferral()).toEqual({ kind: 'unavailable', status: 404 })
	})

	it('maps server codes to message keys', () => {
		expect(referralErrorKey(404, 'referral_code_invalid')).toBe('invalid')
		expect(referralErrorKey(400, 'invalid_request')).toBe('invalid')
		expect(referralErrorKey(409, 'referral_self')).toBe('self')
		expect(referralErrorKey(409, 'referral_already_claimed')).toBe('already')
		expect(referralErrorKey(409, 'referral_not_new')).toBe('notNew')
		expect(referralErrorKey(409, 'referral_off')).toBe('off')
		expect(referralErrorKey(429, 'rate_limited')).toBe('limited')
		expect(referralErrorKey(500, null)).toBe('generic')
	})

	it('cleans a typed code like the server does', () => {
		expect(cleanReferralCode(' abcd-2345 ')).toBe('ABCD2345')
		expect(cleanReferralCode('abcd23ß')).toBe('abcd23ß')
	})

	it('keeps a code from a share link for this tab only when it looks right', () => {
		const data = new Map<string, string>()
		const store = {
			getItem: (key: string) => data.get(key) ?? null,
			setItem: (key: string, value: string) => void data.set(key, value),
			removeItem: (key: string) => void data.delete(key),
		}
		expect(captureReferralCode('?ref=abcd-2345', store)).toBe('ABCD2345')
		expect(referralCodeIsStored(store, 'ABCD2345')).toBe(true)
		// A later visit without the link still finds it.
		expect(captureReferralCode('', store)).toBe('ABCD2345')
		forgetReferralCode(store)
		expect(captureReferralCode('', store)).toBeNull()
		for (const bad of [
			'?ref=short',
			'?ref=ABCD234O',
			'?ref=<script>',
			'?x=1',
		]) {
			expect(captureReferralCode(bad, store)).toBeNull()
		}
		expect(data.size).toBe(0)
		// Storage that throws never breaks the page.
		const broken = {
			getItem: () => {
				throw new Error('blocked')
			},
			setItem: () => {
				throw new Error('blocked')
			},
		}
		expect(captureReferralCode('?ref=ABCD2345', broken)).toBe('ABCD2345')
		expect(captureReferralCode('', broken)).toBeNull()
		// So the page can tell it must keep the code in the address bar.
		expect(referralCodeIsStored(broken, 'ABCD2345')).toBe(false)
		const silent = { getItem: () => null, setItem: () => {} }
		expect(captureReferralCode('?ref=ABCD2345', silent)).toBe('ABCD2345')
		expect(referralCodeIsStored(silent, 'ABCD2345')).toBe(false)
		expect(referralCodeIsStored(null, 'ABCD2345')).toBe(false)
	})
})
