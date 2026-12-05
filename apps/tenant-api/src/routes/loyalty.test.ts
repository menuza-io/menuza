import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { brand } from '@repo/config/brand'
import {
	customers,
	destroyTenantDb,
	getTenantDb,
	loyaltyRedemptions,
	loyaltyRewards,
	provisionTenantDb,
} from '@repo/tenant-db'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { syncEnvFromProcess } from '../lib/secrets.ts'
import { adjustPoints, saveProgram } from '../services/loyalty-service.ts'
import { replaceTiers, saveExpiry } from '../services/loyalty-tiers-service.ts'
import {
	createReward,
	decideRedemption,
	redeemReward,
} from '../services/loyalty-rewards-service.ts'
import { loyaltyCustomerRoutes } from './loyalty.ts'

const ORG = 'clw9x0a12000008l00test41'
const jwtSecret = 'test-jwt-secret-123456789'

const flag = vi.hoisted(() => vi.fn())
vi.mock('../lib/loyalty-flag.ts', () => ({ isLoyaltyEnabled: flag }))
vi.mock('../lib/origin.ts', () => ({
	findActiveOrganizationById: vi.fn(async () => ({
		id: 'clw9x0a12000008l00test41',
		slug: 'loyalty-wallet',
		customDomain: null,
		hasProvisionedDb: true,
		dataRegion: process.env.DATA_REGION ?? 'us',
	})),
}))

async function tokenFor(customerId: string, audience = 'tenant-api') {
	return new SignJWT({
		customerId,
		orgId: ORG,
		name: 'Sam',
		orgSlug: 'loyalty-wallet',
		type: 'access',
	})
		.setProtectedHeader({ alg: 'HS256' })
		.setAudience(audience)
		.setIssuer(brand.slug)
		.setExpirationTime('15m')
		.sign(new TextEncoder().encode(jwtSecret))
}

const PROGRAM = {
	status: 'active' as const,
	unitLabel: 'stars' as const,
	earnMethod: 'visit' as const,
	earnPoints: 1,
	earnPerMinor: 100,
	currency: null,
	minimumSpendMinor: 0,
	timeZone: 'UTC',
	welcomePoints: 0,
}
const REWARD = {
	name: 'Free drink',
	description: 'Any size',
	pointsCost: 50,
	status: 'active' as const,
}

describe('customer loyalty wallet routes', () => {
	let tempDir: string
	let app: Hono
	let sam: string
	let alex: string
	let samToken: string
	let alexToken: string
	let rewardId: string

	const call = (
		method: string,
		url: string,
		body?: unknown,
		token: string | null = samToken,
	) =>
		app.request(`/loyalty${url}`, {
			method,
			headers: {
				...(token ? { Authorization: `Bearer ${token}` } : {}),
				'Content-Type': 'application/json',
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		})
	const redeem = (key: string, id = () => rewardId, token = samToken) =>
		call('POST', '/redemptions', { rewardId: id(), idempotencyKey: key }, token)

	async function give(customerId: string, points: number, key: string) {
		const db = await getTenantDb(ORG)
		const result = await adjustPoints(db, {
			customerId,
			points,
			reason: 'goodwill',
			idempotencyKey: key,
			actor: 'op',
			now: Date.now(),
		})
		expect(result.ok).toBe(true)
	}

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-wallet-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.JWT_SECRET = jwtSecret
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		syncEnvFromProcess()
		flag.mockReset().mockResolvedValue(true)
		await provisionTenantDb(ORG)
		const db = await getTenantDb(ORG)
		const [a, b] = await db
			.insert(customers)
			.values([
				{ name: 'Sam Private', phone: '+15555550111', phoneVerified: true },
				{ name: 'Alex Private', phone: '+15555550112', phoneVerified: true },
			])
			.returning()
		sam = a!.id
		alex = b!.id
		samToken = await tokenFor(sam)
		alexToken = await tokenFor(alex)
		await saveProgram(db, PROGRAM, 'op', Date.now())
		const created = await createReward(db, REWARD, 'op', Date.now())
		if (!created.ok) throw new Error('reward')
		rewardId = created.value.reward.id
		app = new Hono()
		app.route('/loyalty', loyaltyCustomerRoutes)
	})

	afterEach(async () => {
		await destroyTenantDb(ORG).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
		delete process.env.TENANT_DB_DIR
	})

	const ROUTES: Array<[string, string, unknown?]> = [
		['GET', '/wallet'],
		['GET', '/history'],
		['GET', '/rewards'],
		['POST', '/redemptions', { rewardId: 'x', idempotencyKey: 'abcdefgh' }],
		['POST', '/redemptions/abc/cancel'],
	]

	it('needs a customer access token on every route', async () => {
		const operatorShaped = await tokenFor(sam, 'tenant-api-operator')
		for (const [method, url, body] of ROUTES) {
			expect((await call(method, url, body, null)).status).toBe(401)
			expect((await call(method, url, body, 'garbage')).status).toBe(401)
			expect((await call(method, url, body, operatorShaped)).status).toBe(401)
		}
		expect(flag).not.toHaveBeenCalled()
	})

	it('refuses every route when the flag is off or unknown', async () => {
		await give(sam, 100, 'seed-key-1')
		flag.mockResolvedValue(false)
		for (const [method, url, body] of ROUTES) {
			const res = await call(method, url, body)
			expect(res.status).toBe(404)
			expect(await res.json()).toEqual({ error: 'loyalty_unavailable' })
		}
		flag.mockResolvedValue(null)
		for (const [method, url, body] of ROUTES) {
			expect((await call(method, url, body)).status).toBe(503)
		}
		const db = await getTenantDb(ORG)
		expect(await db.select().from(loyaltyRedemptions)).toHaveLength(0)
		expect(flag).toHaveBeenCalledWith(ORG)
	})

	it('shows only the signed-in customer their own balance, with no PII', async () => {
		await give(sam, 120, 'seed-key-1')
		await give(alex, 7, 'seed-key-2')
		const res = await call('GET', '/wallet')
		expect(res.status).toBe(200)
		expect(res.headers.get('Cache-Control')).toBe('private, no-store')
		const body = await res.json()
		expect(body.wallet).toEqual({
			program: { status: 'active', unitLabel: 'stars' },
			balance: 120,
			lifetimeEarned: 120,
			redemptions: [],
			tier: null,
			expiry: null,
		})
		const text = JSON.stringify(body)
		for (const secret of ['Sam Private', 'Alex Private', '+1555', sam, alex]) {
			expect(text).not.toContain(secret)
		}
		const other = await (
			await call('GET', '/wallet', undefined, alexToken)
		).json()
		expect(other.wallet.balance).toBe(7)
	})

	it('shows the tier reached and the next one, and when points expire', async () => {
		const db = await getTenantDb(ORG)
		await replaceTiers(
			db,
			[
				{ name: 'Silver', threshold: 100, multiplierBp: 15_000 },
				{ name: 'Gold', threshold: 500, multiplierBp: 20_000 },
			],
			'op',
			Date.now(),
		)
		await give(sam, 120, 'seed-key-1')
		await saveExpiry(db, 12, 'op', Date.now())
		const body = await (await call('GET', '/wallet')).json()
		expect(body.wallet.tier).toEqual({
			current: { name: 'Silver', multiplierBp: 15_000 },
			next: { name: 'Gold', threshold: 500, pointsToGo: 380 },
		})
		expect(body.wallet.expiry).toMatchObject({
			months: 12,
			nextExpiryPoints: 120,
			expiringWithin30d: 0,
		})
		expect(body.wallet.expiry.nextExpiryAt).toBeGreaterThan(Date.now())
		// Another customer's wallet starts with no tier reached.
		const other = await (
			await call('GET', '/wallet', undefined, alexToken)
		).json()
		expect(other.wallet.tier.current).toBeNull()
		expect(other.wallet.expiry.nextExpiryAt).toBeNull()
	})

	it('shows a zero balance before any activity and 404 for an erased customer', async () => {
		const body = await (await call('GET', '/wallet')).json()
		expect(body.wallet.balance).toBe(0)
		const db = await getTenantDb(ORG)
		await db.delete(customers).where(eq(customers.id, sam))
		const res = await call('GET', '/wallet')
		expect(res.status).toBe(404)
		expect(await res.json()).toEqual({ error: 'customer_not_found' })
	})

	it('pages only the customer own history', async () => {
		for (let i = 0; i < 25; i++) await give(sam, 2, `sam-key-${i}-abc`)
		await give(alex, 9, 'alex-key-1-abc')
		const first = await (await call('GET', '/history')).json()
		expect(first.total).toBe(25)
		expect(first.entries).toHaveLength(20)
		expect(first.limit).toBe(20)
		expect(Object.keys(first.entries[0]).sort()).toEqual([
			'balanceAfter',
			'createdAt',
			'id',
			'points',
			'reason',
			'type',
		])
		const second = await (await call('GET', '/history?page=2')).json()
		expect(second.entries).toHaveLength(5)
		expect(
			[...first.entries, ...second.entries].every((e) => e.points === 2),
		).toBe(true)
		const odd = await call('GET', '/history?page=abc')
		expect((await odd.json()).page).toBe(1)
		const huge = await call('GET', '/history?page=99999999999999999999')
		expect(huge.status).toBe(200)
		expect((await huge.json()).entries).toEqual([])
	})

	it('lists active rewards only, with just the public fields', async () => {
		const db = await getTenantDb(ORG)
		const archived = await createReward(
			db,
			{ ...REWARD, name: 'Old reward', status: 'archived' },
			'op',
			Date.now(),
		)
		expect(archived.ok).toBe(true)
		const res = await call('GET', '/rewards')
		expect(res.status).toBe(200)
		expect((await res.json()).rewards).toEqual([
			{
				id: rewardId,
				name: 'Free drink',
				description: 'Any size',
				pointsCost: 50,
			},
		])
	})

	it('holds points for a member redemption, once per key', async () => {
		await give(sam, 120, 'seed-key-1')
		const first = await redeem('member-key-1')
		expect(first.status).toBe(201)
		const body = await first.json()
		expect(body.balance).toBe(70)
		expect(body.replayed).toBe(false)
		expect(body.redemption).toMatchObject({
			rewardId,
			rewardName: 'Free drink',
			points: 50,
			state: 'held',
			initiator: 'member',
			decidedAt: null,
		})
		expect(body.redemption).not.toHaveProperty('customerId')
		expect(body.redemption).not.toHaveProperty('customerName')
		const again = await redeem('member-key-1')
		expect(again.status).toBe(200)
		expect((await again.json()).replayed).toBe(true)
		const wallet = await (await call('GET', '/wallet')).json()
		expect(wallet.wallet.balance).toBe(70)
		expect(wallet.wallet.redemptions).toHaveLength(1)
	})

	it('keeps idempotency keys private to each customer', async () => {
		await give(sam, 60, 'seed-key-1')
		await give(alex, 60, 'seed-key-2')
		expect((await redeem('shared-key-1')).status).toBe(201)
		const alexs = await redeem('shared-key-1', () => rewardId, alexToken)
		expect(alexs.status).toBe(201)
		expect((await alexs.json()).replayed).toBe(false)
		const db = await getTenantDb(ORG)
		expect(await db.select().from(loyaltyRedemptions)).toHaveLength(2)
	})

	it('refuses the same key for a different reward', async () => {
		await give(sam, 500, 'seed-key-1')
		const db = await getTenantDb(ORG)
		const other = await createReward(
			db,
			{ ...REWARD, name: 'Free snack', pointsCost: 20 },
			'op',
			Date.now(),
		)
		if (!other.ok) throw new Error('reward')
		expect((await redeem('member-key-1')).status).toBe(201)
		const res = await redeem('member-key-1', () => other.value.reward.id)
		expect(res.status).toBe(409)
		expect(await res.json()).toEqual({ error: 'idempotency_conflict' })
	})

	it('refuses a redemption the balance, program or reward does not allow', async () => {
		await give(sam, 10, 'seed-key-1')
		const poor = await redeem('member-key-1')
		expect(poor.status).toBe(409)
		expect(await poor.json()).toEqual({ error: 'insufficient_balance' })
		const missing = await redeem('member-key-2', () => 'nope')
		expect(missing.status).toBe(404)
		await give(sam, 100, 'seed-key-2')
		const db = await getTenantDb(ORG)
		await saveProgram(db, { ...PROGRAM, status: 'paused' }, 'op', Date.now())
		const paused = await redeem('member-key-3')
		expect(paused.status).toBe(409)
		expect(await paused.json()).toEqual({ error: 'program_inactive' })
		await saveProgram(db, PROGRAM, 'op', Date.now())
		await db.update(loyaltyRewards).set({ status: 'archived' })
		const archived = await redeem('member-key-4')
		expect(archived.status).toBe(409)
		expect(await archived.json()).toEqual({ error: 'reward_archived' })
		expect(await db.select().from(loyaltyRedemptions)).toHaveLength(0)
	})

	it('validates the body and ignores a customer id in it', async () => {
		await give(sam, 100, 'seed-key-1')
		for (const body of [
			undefined,
			{},
			{ rewardId: rewardId },
			{ rewardId: 5, idempotencyKey: 'abcdefgh' },
			{ rewardId: rewardId, idempotencyKey: 'short' },
			{ rewardId: 'bad id!', idempotencyKey: 'abcdefgh' },
			{ rewardId: rewardId, idempotencyKey: 'abcdefgh'.repeat(9) },
		]) {
			expect((await call('POST', '/redemptions', body)).status).toBe(400)
		}
		const res = await call('POST', '/redemptions', {
			rewardId,
			idempotencyKey: 'member-key-1',
			customerId: alex,
		})
		expect(res.status).toBe(201)
		const db = await getTenantDb(ORG)
		const rows = await db.select().from(loyaltyRedemptions)
		expect(rows).toHaveLength(1)
		expect(rows[0]!.customerId).toBe(sam)
		expect(rows[0]!.createdBy).toBe(`customer:${sam}`)
	})

	it('lets a customer cancel their own hold and get the points back once', async () => {
		await give(sam, 120, 'seed-key-1')
		const held = await (await redeem('member-key-1')).json()
		const id = held.redemption.id
		const res = await call('POST', `/redemptions/${id}/cancel`)
		expect(res.status).toBe(200)
		const body = await res.json()
		expect(body.balance).toBe(120)
		expect(body.redemption.state).toBe('cancelled')
		const again = await call('POST', `/redemptions/${id}/cancel`)
		expect(again.status).toBe(200)
		expect((await again.json()).balance).toBe(120)
		const wallet = await (await call('GET', '/wallet')).json()
		expect(wallet.wallet.balance).toBe(120)
		const history = await (await call('GET', '/history')).json()
		expect(
			history.entries.filter(
				(e: { type: string }) => e.type === 'redeem_release',
			),
		).toHaveLength(1)
	})

	it('cannot cancel, or even see, another customer redemption', async () => {
		await give(sam, 120, 'seed-key-1')
		const held = await (await redeem('member-key-1')).json()
		const id = held.redemption.id
		const res = await call(
			'POST',
			`/redemptions/${id}/cancel`,
			undefined,
			alexToken,
		)
		expect(res.status).toBe(404)
		expect(await res.json()).toEqual({ error: 'redemption_not_found' })
		const missing = await call(
			'POST',
			'/redemptions/nope/cancel',
			undefined,
			alexToken,
		)
		expect(missing.status).toBe(404)
		const alexWallet = await (
			await call('GET', '/wallet', undefined, alexToken)
		).json()
		expect(alexWallet.wallet.redemptions).toEqual([])
		const db = await getTenantDb(ORG)
		const [row] = await db
			.select()
			.from(loyaltyRedemptions)
			.where(eq(loyaltyRedemptions.id, id))
		expect(row!.state).toBe('held')
		expect((await (await call('GET', '/wallet')).json()).wallet.balance).toBe(
			70,
		)
	})

	it('cannot cancel a decided redemption, and can cancel while paused', async () => {
		await give(sam, 200, 'seed-key-1')
		const a = (await (await redeem('member-key-1')).json()).redemption.id
		const b = (await (await redeem('member-key-2')).json()).redemption.id
		const db = await getTenantDb(ORG)
		const confirmed = await decideRedemption(db, {
			redemptionId: a,
			decision: 'confirm',
			actor: 'op',
			now: Date.now(),
		})
		expect(confirmed.ok).toBe(true)
		const late = await call('POST', `/redemptions/${a}/cancel`)
		expect(late.status).toBe(409)
		expect(await late.json()).toEqual({ error: 'redemption_decided' })
		await saveProgram(db, { ...PROGRAM, status: 'paused' }, 'op', Date.now())
		const cancelled = await call('POST', `/redemptions/${b}/cancel`)
		expect(cancelled.status).toBe(200)
		expect((await cancelled.json()).balance).toBe(150)
		expect((await call('POST', '/redemptions/bad id!/cancel')).status).toBe(400)
	})

	it('cannot cancel a hold an operator placed for the customer', async () => {
		await give(sam, 120, 'seed-key-1')
		const db = await getTenantDb(ORG)
		const held = await redeemReward(db, {
			customerId: sam,
			rewardId,
			idempotencyKey: 'operator-key-1',
			initiator: 'operator',
			actor: 'op',
			now: Date.now(),
		})
		if (!held.ok) throw new Error('hold')
		const id = held.value.redemption.id
		const res = await call('POST', `/redemptions/${id}/cancel`)
		expect(res.status).toBe(404)
		expect(await res.json()).toEqual({ error: 'redemption_not_found' })
		const [row] = await db
			.select()
			.from(loyaltyRedemptions)
			.where(eq(loyaltyRedemptions.id, id))
		expect(row!.state).toBe('held')
		expect((await (await call('GET', '/wallet')).json()).wallet.balance).toBe(
			70,
		)
	})

	it('never lets two overlapping redemptions spend the same points', async () => {
		await give(sam, 60, 'seed-key-1')
		const results = await Promise.all([
			redeem('member-key-1'),
			redeem('member-key-2'),
		])
		expect(results.map((r) => r.status).sort()).toEqual([201, 409])
		expect((await (await call('GET', '/wallet')).json()).wallet.balance).toBe(
			10,
		)
	})
})
