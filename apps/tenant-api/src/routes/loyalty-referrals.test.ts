import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { brand } from '@repo/config/brand'
import {
	customers,
	destroyTenantDb,
	getTenantDb,
	loyaltyAccounts,
	loyaltyLedger,
	loyaltyReferralCodes,
	loyaltyReferrals,
	provisionTenantDb,
} from '@repo/tenant-db'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { retryOnSqliteBusy } from '../lib/sqlite-retry.ts'
import { syncEnvFromProcess } from '../lib/secrets.ts'
import {
	clearLoyaltyEarnSources,
	registerLoyaltyEarnSource,
	type LoyaltyEarnFacts,
} from '../services/loyalty-earn-sources.ts'
import {
	claimReferral,
	creditReferralInTx,
	saveReferralSettings,
} from '../services/loyalty-referral-service.ts'
import { earnFromSource, saveProgram } from '../services/loyalty-service.ts'
import { erasePerson } from '../services/person-erasure-service.ts'
import { loyaltyCustomerRoutes } from './loyalty.ts'
import { loyaltyOperatorRoutes } from './operator-loyalty.ts'

const ORG = 'clw9x0a12000008l00test61'
const jwtSecret = 'test-jwt-secret-123456789'
const operatorSecret = 'test-operator-secret-123456789'

const flag = vi.hoisted(() => vi.fn())
const limitByKey = vi.hoisted(() => vi.fn())
vi.mock('../lib/rate-limit.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../lib/rate-limit.ts')>()),
	rateLimitByKey: limitByKey,
}))
vi.mock('../lib/loyalty-flag.ts', () => ({ isLoyaltyEnabled: flag }))
vi.mock('../lib/origin.ts', () => ({
	findActiveOrganizationById: vi.fn(async () => ({
		id: 'clw9x0a12000008l00test61',
		slug: 'loyalty-referrals',
		customDomain: null,
		hasProvisionedDb: true,
		dataRegion: process.env.DATA_REGION ?? 'us',
	})),
}))

function customerToken(customerId: string) {
	return new SignJWT({
		customerId,
		orgId: ORG,
		name: 'Private Name',
		orgSlug: 'loyalty-referrals',
		type: 'access',
	})
		.setProtectedHeader({ alg: 'HS256' })
		.setAudience('tenant-api')
		.setIssuer(brand.slug)
		.setExpirationTime('15m')
		.sign(new TextEncoder().encode(jwtSecret))
}

function operatorToken(claims: Record<string, unknown> = {}) {
	return new SignJWT({
		orgId: ORG,
		role: 'operator',
		sub: 'user-1',
		area: 'customers',
		loyalty: true,
		...claims,
	})
		.setProtectedHeader({ alg: 'HS256' })
		.setAudience('tenant-api-operator')
		.setIssuer(brand.shortName)
		.setExpirationTime('15m')
		.sign(new TextEncoder().encode(operatorSecret))
}

const PROGRAM = {
	status: 'active' as const,
	unitLabel: 'points' as const,
	earnMethod: 'spend' as const,
	earnPoints: 1,
	earnPerMinor: 100,
	currency: 'USD',
	minimumSpendMinor: 0,
	timeZone: 'UTC',
	welcomePoints: 0,
}

describe('loyalty referrals', () => {
	let tempDir: string
	let app: Hono
	let ids: Record<'ann' | 'bob' | 'cy', string>
	let tokens: Record<'ann' | 'bob' | 'cy', string>
	const events = new Map<string, LoyaltyEarnFacts>()

	const call = (
		who: 'ann' | 'bob' | 'cy' | null,
		method: string,
		url: string,
		body?: unknown,
	) =>
		app.request(`/loyalty${url}`, {
			method,
			headers: {
				...(who ? { Authorization: `Bearer ${tokens[who]}` } : {}),
				'Content-Type': 'application/json',
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		})
	const operator = async (
		method: string,
		url: string,
		body?: unknown,
		claims: Record<string, unknown> = { canUpdate: true },
	) =>
		app.request(`/operator/loyalty${url}`, {
			method,
			headers: {
				Authorization: `Bearer ${await operatorToken(claims)}`,
				'Content-Type': 'application/json',
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		})
	const codeOf = async (who: 'ann' | 'bob' | 'cy') =>
		(await (await call(who, 'GET', '/referral')).json()).referral.code as string
	const sale = (ref: string, customerId: string) =>
		events.set(ref, {
			customerId,
			occurredAt: Date.UTC(2026, 5, 1, 12),
			amountMinor: 2500,
			currency: 'USD',
			state: 'completed',
		})
	const earn = async (ref: string) => {
		const result = await earnFromSource(await getTenantDb(ORG), {
			source: 'shop_order',
			sourceRef: ref,
			now: Date.now(),
		})
		expect(result.ok).toBe(true)
		return result
	}
	const balance = async (customerId: string) => {
		const [row] = await (
			await getTenantDb(ORG)
		)
			.select()
			.from(loyaltyAccounts)
			.where(eq(loyaltyAccounts.customerId, customerId))
		return row?.balance ?? 0
	}
	const configure = async (referrerPoints = 50, refereePoints = 20) => {
		const result = await operator('PUT', '/referrals', {
			referrerPoints,
			refereePoints,
		})
		expect(result.status).toBe(200)
	}

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-referral-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.JWT_SECRET = jwtSecret
		process.env.TENANT_OPERATOR_TOKEN = operatorSecret
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		syncEnvFromProcess()
		flag.mockReset().mockResolvedValue(true)
		limitByKey.mockReset().mockReturnValue({ limited: false })
		await provisionTenantDb(ORG)
		const db = await getTenantDb(ORG)
		const rows = await db
			.insert(customers)
			.values([
				{ name: 'Ann Private', phone: '+15555550201', phoneVerified: true },
				{ name: 'Bob Private', phone: '+15555550202', phoneVerified: true },
				{ name: 'Cy Private', phone: '+15555550203', phoneVerified: true },
			])
			.returning()
		ids = { ann: rows[0]!.id, bob: rows[1]!.id, cy: rows[2]!.id }
		tokens = {
			ann: await customerToken(ids.ann),
			bob: await customerToken(ids.bob),
			cy: await customerToken(ids.cy),
		}
		await saveProgram(db, PROGRAM, 'op', Date.now())
		events.clear()
		clearLoyaltyEarnSources()
		registerLoyaltyEarnSource({
			type: 'shop_order',
			read: async (_db, ref) => events.get(ref) ?? null,
		})
		app = new Hono()
		app.route('/loyalty', loyaltyCustomerRoutes)
		app.route('/operator/loyalty', loyaltyOperatorRoutes)
	})

	afterEach(async () => {
		clearLoyaltyEarnSources()
		await destroyTenantDb(ORG).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it('needs a customer token and the loyalty flag on the customer routes', async () => {
		await configure()
		for (const [method, url, body] of [
			['GET', '/referral'],
			['POST', '/referral/claim', { code: 'ABCD2345' }],
		] as const) {
			expect((await call(null, method, url, body)).status).toBe(401)
		}
		flag.mockResolvedValue(false)
		for (const [method, url, body] of [
			['GET', '/referral'],
			['POST', '/referral/claim', { code: 'ABCD2345' }],
		] as const) {
			const res = await call('ann', method, url, body)
			expect(res.status).toBe(404)
			expect(await res.json()).toEqual({ error: 'loyalty_unavailable' })
		}
		expect(
			await (await getTenantDb(ORG)).select().from(loyaltyReferralCodes),
		).toEqual([])
	})

	it('guards the operator settings routes', async () => {
		const body = { referrerPoints: 5, refereePoints: 5 }
		expect(
			(await operator('PUT', '/referrals', body, { canUpdate: false })).status,
		).toBe(403)
		expect(
			(await operator('PUT', '/referrals', body, { loyalty: undefined }))
				.status,
		).toBe(401)
		expect(
			(await operator('GET', '/referrals', undefined, { canUpdate: false }))
				.status,
		).toBe(200)
		for (const bad of [
			{ referrerPoints: -1, refereePoints: 0 },
			{ referrerPoints: 1.5, refereePoints: 0 },
			{ referrerPoints: 100_001, refereePoints: 0 },
			{ referrerPoints: '5', refereePoints: 0 },
			{ refereePoints: 5 },
		]) {
			expect((await operator('PUT', '/referrals', bad)).status).toBe(400)
		}
		await configure(7, 3)
		const saved = await (await operator('GET', '/referrals')).json()
		expect(saved.referrals).toMatchObject({
			settings: { referrerPoints: 7, refereePoints: 3 },
			pending: 0,
			credited: 0,
		})
	})

	it('shows no code while referrals are off or the program is paused', async () => {
		let card = (await (await call('ann', 'GET', '/referral')).json()).referral
		expect(card).toMatchObject({ enabled: false, code: null, canClaim: false })
		await configure()
		await saveProgram(
			await getTenantDb(ORG),
			{ ...PROGRAM, status: 'paused' },
			'op',
			Date.now(),
		)
		card = (await (await call('ann', 'GET', '/referral')).json()).referral
		expect(card.enabled).toBe(false)
		const claim = await call('bob', 'POST', '/referral/claim', {
			code: 'ABCD2345',
		})
		expect(claim.status).toBe(409)
		expect(await claim.json()).toEqual({ error: 'referral_off' })
	})

	it('gives each customer one stable code and no names', async () => {
		await configure()
		const first = await codeOf('ann')
		expect(first).toMatch(/^[2-9A-HJKMNP-Z]{8}$/)
		expect(await codeOf('ann')).toBe(first)
		expect(await codeOf('bob')).not.toBe(first)
		const res = await call('ann', 'GET', '/referral')
		const text = await res.text()
		expect(res.headers.get('cache-control')).toBe('private, no-store')
		expect(text).not.toMatch(/Private|\+1555|"customerId"/)
		expect(JSON.parse(text).referral).toMatchObject({
			enabled: true,
			referrerPoints: 50,
			refereePoints: 20,
			pending: 0,
			credited: 0,
			hasReferrer: false,
			canClaim: true,
		})
	})

	it('pays both sides once, on the friend first earn', async () => {
		await configure()
		const code = await codeOf('ann')
		const claim = await call('bob', 'POST', '/referral/claim', { code })
		expect(claim.status).toBe(201)
		expect(await claim.json()).toEqual({ claimed: true, refereePoints: 20 })
		expect(await balance(ids.ann)).toBe(0)
		expect(await balance(ids.bob)).toBe(0)
		const pending = (await (await call('ann', 'GET', '/referral')).json())
			.referral
		expect(pending).toMatchObject({ pending: 1, credited: 0 })

		sale('o1', ids.bob)
		await earn('o1')
		// 25 earned + 20 bonus for the friend; 50 for the referrer.
		expect(await balance(ids.bob)).toBe(45)
		expect(await balance(ids.ann)).toBe(50)
		// The same event again, and a second event, pay nothing more.
		await earn('o1')
		sale('o2', ids.bob)
		await earn('o2')
		expect(await balance(ids.bob)).toBe(70)
		expect(await balance(ids.ann)).toBe(50)

		const rows = await (
			await getTenantDb(ORG)
		)
			.select()
			.from(loyaltyLedger)
			.where(eq(loyaltyLedger.type, 'referral'))
		expect(rows.map((r) => r.idempotencyKey).sort()).toHaveLength(2)
		const card = (await (await call('ann', 'GET', '/referral')).json()).referral
		expect(card).toMatchObject({ pending: 0, credited: 1 })
		const summary = (await (await operator('GET', '/referrals')).json())
			.referrals
		expect(summary).toMatchObject({
			pending: 0,
			credited: 1,
			referrerPointsGranted: 50,
			refereePointsGranted: 20,
		})
		// The friend cannot see who referred them.
		const bobCard = await (await call('bob', 'GET', '/referral')).text()
		expect(bobCard).not.toContain(ids.ann)
		expect(JSON.parse(bobCard).referral).toMatchObject({
			hasReferrer: true,
			canClaim: false,
		})
	})

	it('refuses your own code, a second referrer and an unknown code', async () => {
		await configure()
		const annCode = await codeOf('ann')
		const own = await call('ann', 'POST', '/referral/claim', { code: annCode })
		expect(own.status).toBe(409)
		expect(await own.json()).toEqual({ error: 'referral_self' })

		expect(
			(await call('bob', 'POST', '/referral/claim', { code: annCode })).status,
		).toBe(201)
		// The same code again is the same claim.
		const again = await call('bob', 'POST', '/referral/claim', {
			code: annCode.toLowerCase(),
		})
		expect(again.status).toBe(200)
		// Another referrer is refused.
		const cyCode = await codeOf('cy')
		const second = await call('bob', 'POST', '/referral/claim', {
			code: cyCode,
		})
		expect(second.status).toBe(409)
		expect(await second.json()).toEqual({ error: 'referral_already_claimed' })

		for (const code of ['ZZZZZZZZ', 'short', 'ABCD234!', '', 5]) {
			const res = await call('cy', 'POST', '/referral/claim', { code })
			expect([400, 404]).toContain(res.status)
		}
		expect(
			await (await getTenantDb(ORG)).select().from(loyaltyReferrals),
		).toHaveLength(1)
	})

	it('refuses a friend who has already earned, and a cycle pays nobody twice', async () => {
		await configure()
		sale('o1', ids.bob)
		await earn('o1')
		const code = await codeOf('ann')
		const res = await call('bob', 'POST', '/referral/claim', { code })
		expect(res.status).toBe(409)
		expect(await res.json()).toEqual({ error: 'referral_not_new' })
		expect(
			(await (await call('bob', 'GET', '/referral')).json()).referral.canClaim,
		).toBe(false)
		// Ann cannot then claim Bob's code to loop the bonus back.
		const bobCode = await codeOf('bob')
		expect(
			(await call('ann', 'POST', '/referral/claim', { code: bobCode })).status,
		).toBe(201)
		sale('o2', ids.ann)
		await earn('o2')
		expect(await balance(ids.bob)).toBe(25 + 50)
		expect(await balance(ids.ann)).toBe(25 + 20)
	})

	it('cannot be brought in by a referrer at the limit, and answers like an unknown code', async () => {
		await configure()
		const db = await getTenantDb(ORG)
		const code = await codeOf('ann')
		const extra = await db
			.insert(customers)
			.values(
				Array.from({ length: 100 }, (_, i) => ({
					name: `Friend ${i}`,
					phone: `+1555556${String(i).padStart(4, '0')}`,
				})),
			)
			.returning({ id: customers.id })
		for (const row of extra) {
			await db
				.insert(loyaltyReferrals)
				.values({ referrerCustomerId: ids.ann, refereeCustomerId: row.id })
		}
		const res = await call('bob', 'POST', '/referral/claim', { code })
		expect(res.status).toBe(404)
		expect(await res.json()).toEqual({ error: 'referral_code_invalid' })
	})

	it('rate limits entering codes per customer, before any lookup', async () => {
		await configure()
		const code = await codeOf('ann')
		limitByKey.mockImplementation((name: string) =>
			name === 'customer-loyalty-referral-claim'
				? { limited: true, retryAfter: 42 }
				: { limited: false },
		)
		const res = await call('bob', 'POST', '/referral/claim', { code })
		expect(res.status).toBe(429)
		expect(res.headers.get('retry-after')).toBe('42')
		expect(limitByKey).toHaveBeenCalledWith(
			'customer-loyalty-referral-claim',
			ids.bob,
			{ windowMs: 60 * 60 * 1000, maxRequests: 10 },
		)
		expect(
			await (await getTenantDb(ORG)).select().from(loyaltyReferrals),
		).toEqual([])
	})

	it('reads settings again inside the earn: turning referrals off leaves it pending', async () => {
		await configure()
		const code = await codeOf('ann')
		await call('bob', 'POST', '/referral/claim', { code })
		await configure(0, 0)
		sale('o1', ids.bob)
		await earn('o1')
		expect(await balance(ids.ann)).toBe(0)
		expect(await balance(ids.bob)).toBe(25)
		const [row] = await (await getTenantDb(ORG)).select().from(loyaltyReferrals)
		expect(row?.status).toBe('pending')
		// Turned back on, the friend's next earn pays it.
		await configure(5, 5)
		sale('o2', ids.bob)
		await earn('o2')
		expect(await balance(ids.ann)).toBe(5)
		expect(await balance(ids.bob)).toBe(25 + 25 + 5)
	})

	it('pays the side that fits when the other account is full', async () => {
		await configure()
		const db = await getTenantDb(ORG)
		const code = await codeOf('ann')
		await call('bob', 'POST', '/referral/claim', { code })
		await db
			.insert(loyaltyAccounts)
			.values({ customerId: ids.ann, balance: 10_000_000 })
		sale('o1', ids.bob)
		await earn('o1')
		expect(await balance(ids.ann)).toBe(10_000_000)
		expect(await balance(ids.bob)).toBe(45)
		const [row] = await db.select().from(loyaltyReferrals)
		expect(row).toMatchObject({
			status: 'credited',
			referrerPoints: 0,
			refereePoints: 20,
		})
	})

	it('pays once when two transactions race for the same referral', async () => {
		await configure()
		const db = await getTenantDb(ORG)
		await saveReferralSettings(
			db,
			{ referrerPoints: 9, refereePoints: 9 },
			'op',
			1,
		)
		const code = await codeOf('ann')
		const claimed = await claimReferral(db, {
			customerId: ids.bob,
			code,
			now: Date.now(),
		})
		expect(claimed.ok).toBe(true)
		const { postToLedger } = await import('../services/loyalty-service.ts')
		const { runTenantTransaction } = await import('@repo/tenant-db')
		// Busy retry is what the service does around every transaction.
		const pay = () =>
			retryOnSqliteBusy(() =>
				runTenantTransaction(db, (tx) =>
					creditReferralInTx(tx, postToLedger, {
						refereeCustomerId: ids.bob,
						now: Date.now(),
					}),
				),
			)
		// Both attempts start before either finishes.
		const paid = await Promise.all([pay(), pay()])
		expect(paid.sort()).toEqual([0, 9])
		expect(await balance(ids.ann)).toBe(9)
		expect(await balance(ids.bob)).toBe(9)
		const rows = await db
			.select()
			.from(loyaltyLedger)
			.where(eq(loyaltyLedger.type, 'referral'))
		expect(rows.map((r) => r.idempotencyKey).sort()).toHaveLength(2)
		// A later, sequential attempt is only a replay.
		expect(await pay()).toBe(0)
		expect(await balance(ids.ann)).toBe(9)
	})

	it('keeps the referral pending, not credited, when neither side can be paid', async () => {
		await configure()
		const db = await getTenantDb(ORG)
		const code = await codeOf('ann')
		await call('bob', 'POST', '/referral/claim', { code })
		await db
			.insert(loyaltyAccounts)
			.values({ customerId: ids.ann, balance: 10_000_000 })
		await db
			.insert(loyaltyAccounts)
			.values({ customerId: ids.bob, balance: 9_999_990 })
		sale('o1', ids.bob)
		// The earn itself passes the limit, so give the friend room for it only.
		await db
			.update(loyaltyAccounts)
			.set({ balance: 9_999_970 })
			.where(eq(loyaltyAccounts.customerId, ids.bob))
		await earn('o1')
		const [row] = await db.select().from(loyaltyReferrals)
		expect(row).toMatchObject({
			status: 'pending',
			referrerPoints: 0,
			refereePoints: 0,
		})
		expect(await balance(ids.ann)).toBe(10_000_000)
		// Room appears: the next earn pays it.
		await db
			.update(loyaltyAccounts)
			.set({ balance: 0 })
			.where(eq(loyaltyAccounts.customerId, ids.ann))
		sale('o2', ids.bob)
		await db
			.update(loyaltyAccounts)
			.set({ balance: 0 })
			.where(eq(loyaltyAccounts.customerId, ids.bob))
		await earn('o2')
		const [after] = await db.select().from(loyaltyReferrals)
		expect(after).toMatchObject({
			status: 'credited',
			referrerPoints: 50,
			refereePoints: 20,
		})
	})

	it('reports the same balance on the first earn and on its replay', async () => {
		await configure()
		const code = await codeOf('ann')
		await call('bob', 'POST', '/referral/claim', { code })
		sale('o1', ids.bob)
		const first = await earn('o1')
		const again = await earn('o1')
		if (!first.ok || !again.ok) throw new Error('earn')
		expect(first.value).toMatchObject({ outcome: 'earned', balance: 45 })
		expect(again.value).toMatchObject({
			outcome: 'earned',
			balance: 45,
			replayed: true,
		})
	})

	it('erases a referral with either person', async () => {
		await configure()
		const db = await getTenantDb(ORG)
		const code = await codeOf('ann')
		await call('bob', 'POST', '/referral/claim', { code })
		await codeOf('bob')
		await erasePerson(db, { customerId: ids.bob }, { actorId: 'user-1' })
		expect(await db.select().from(loyaltyReferrals)).toEqual([])
		expect(
			(await db.select().from(loyaltyReferralCodes)).map((r) => r.customerId),
		).toEqual([ids.ann])
		await call('cy', 'POST', '/referral/claim', { code })
		await erasePerson(db, { customerId: ids.ann }, { actorId: 'user-1' })
		expect(await db.select().from(loyaltyReferrals)).toEqual([])
		expect(await db.select().from(loyaltyReferralCodes)).toEqual([])
	})
})
