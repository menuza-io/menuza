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
	loyaltyRedemptions,
	loyaltyRewards,
	provisionTenantDb,
} from '@repo/tenant-db'
import { asc, eq, like } from 'drizzle-orm'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	decideRedemption,
	redeemReward,
} from '../services/loyalty-rewards-service.ts'
import { erasePerson } from '../services/person-erasure-service.ts'
import { loyaltyOperatorRoutes } from './operator-loyalty.ts'

const ORG_A = 'clw9x0a12000008l00test91'
const ORG_B = 'clw9x0a12000008l00test92'
const secret = 'test-operator-secret-123456789'

function mint(claims: Record<string, unknown> = {}, orgId = ORG_A) {
	return new SignJWT({
		orgId,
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
		.sign(new TextEncoder().encode(secret))
}

const PROGRAM = {
	status: 'active',
	unitLabel: 'points',
	earnMethod: 'visit',
	earnPoints: 1,
	earnPerMinor: 100,
	currency: null,
	minimumSpendMinor: 0,
	timeZone: 'UTC',
	welcomePoints: 0,
}

describe('operator loyalty rewards and redemptions', () => {
	let tempDir: string
	let app: Hono
	let writer: string
	let reader: string

	const call = (
		method: string,
		route: string,
		token: string | null,
		body?: unknown,
	) =>
		app.request(`/operator/loyalty${route}`, {
			method,
			headers: {
				...(token ? { Authorization: `Bearer ${token}` } : {}),
				'Content-Type': 'application/json',
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		})
	const give = (customerId: string, points: number, key: string) =>
		call('POST', `/members/${customerId}/adjust`, writer, {
			points,
			reason: 'goodwill',
			idempotencyKey: key,
		})
	const addReward = async (
		changes: Record<string, unknown> = {},
		token = writer,
	) =>
		call('POST', '/rewards', token, {
			name: 'Free drink',
			description: null,
			pointsCost: 50,
			status: 'active',
			...changes,
		})
	const redeem = (
		customerId: string,
		rewardId: string,
		key: string,
		token = writer,
	) =>
		call('POST', `/members/${customerId}/redemptions`, token, {
			rewardId,
			idempotencyKey: key,
		})
	async function rewardId(changes: Record<string, unknown> = {}) {
		const res = await addReward(changes)
		expect(res.status).toBe(201)
		return ((await res.json()) as { reward: { id: string } }).reward.id
	}
	async function balance(customerId: string) {
		const db = await getTenantDb(ORG_A)
		const [row] = await db
			.select()
			.from(loyaltyAccounts)
			.where(eq(loyaltyAccounts.customerId, customerId))
		return row
	}

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-rewards-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		process.env.JWT_SECRET = secret
		process.env.TENANT_OPERATOR_TOKEN = secret
		await provisionTenantDb(ORG_A)
		await provisionTenantDb(ORG_B)
		const db = await getTenantDb(ORG_A)
		await db.insert(customers).values([
			{ id: 'c1', name: 'Ada Lovelace', phone: '+15550001' },
			{ id: 'c2', name: 'Grace', phone: '+15550002' },
		])
		app = new Hono()
		app.route('/operator/loyalty', loyaltyOperatorRoutes)
		writer = await mint({ canUpdate: true })
		reader = await mint()
		expect((await call('PUT', '/program', writer, PROGRAM)).status).toBe(200)
	})

	afterEach(async () => {
		await destroyTenantDb(ORG_A).catch(() => {})
		await destroyTenantDb(ORG_B).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it('needs a loyalty token, and canUpdate for every write', async () => {
		const plain = await mint({ loyalty: undefined, canUpdate: true })
		for (const token of [null, plain]) {
			expect((await call('GET', '/rewards', token)).status).toBe(401)
			expect((await call('GET', '/redemptions', token)).status).toBe(401)
			expect((await addReward({}, token as string)).status).toBe(401)
		}
		const id = await rewardId()
		const writes: [string, string, unknown][] = [
			['POST', '/rewards', { name: 'x', pointsCost: 1, status: 'active' }],
			['PUT', `/rewards/${id}`, { name: 'x', pointsCost: 1, status: 'active' }],
			[
				'POST',
				'/members/c1/redemptions',
				{ rewardId: id, idempotencyKey: 'key-00001' },
			],
			['POST', '/redemptions/abc/confirm', undefined],
			['POST', '/redemptions/abc/cancel', undefined],
		]
		for (const [method, route, body] of writes) {
			expect((await call(method, route, reader, body)).status, route).toBe(403)
		}
		expect((await call('GET', '/rewards', reader)).status).toBe(200)
	})

	it('creates, edits, archives and lists rewards, and validates input', async () => {
		for (const bad of [
			{ name: '   ' },
			{ name: 'x'.repeat(81) },
			{ pointsCost: 0 },
			{ pointsCost: 1.5 },
			{ pointsCost: 10_000_001 },
			{ pointsCost: Number.MAX_SAFE_INTEGER + 2 },
			{ status: 'deleted' },
			{ description: 'x'.repeat(281) },
		]) {
			expect((await addReward(bad)).status, JSON.stringify(bad)).toBe(400)
		}
		const id = await rewardId({ description: '  A drink  ' })
		const put = await call('PUT', `/rewards/${id}`, writer, {
			name: 'Large drink',
			description: '',
			pointsCost: 80,
			status: 'archived',
		})
		expect(put.status).toBe(200)
		expect(((await put.json()) as any).reward).toMatchObject({
			id,
			name: 'Large drink',
			description: null,
			pointsCost: 80,
			status: 'archived',
		})
		await rewardId({ name: 'Sticker', pointsCost: 5 })
		const list = (await (await call('GET', '/rewards', reader)).json()) as any
		// Active first, then archived.
		expect(list.rewards.map((r: any) => r.name)).toEqual([
			'Sticker',
			'Large drink',
		])
		expect(
			(
				await call('PUT', '/rewards/nope', writer, {
					name: 'x',
					description: null,
					pointsCost: 1,
					status: 'active',
				})
			).status,
		).toBe(404)
	})

	it('holds points, then confirm settles without moving the balance again', async () => {
		const id = await rewardId()
		await give('c1', 120, 'give-00001')
		const res = await redeem('c1', id, 'redeem-0001')
		expect(res.status).toBe(201)
		const body = (await res.json()) as any
		expect(body).toMatchObject({
			balance: 70,
			replayed: false,
			redemption: {
				state: 'held',
				points: 50,
				rewardName: 'Free drink',
				initiator: 'operator',
				customerName: 'Ada Lovelace',
			},
		})
		expect(await balance('c1')).toMatchObject({
			balance: 70,
			lifetimeEarned: 120,
		})

		const confirm = await call(
			'POST',
			`/redemptions/${body.redemption.id}/confirm`,
			writer,
		)
		expect(confirm.status).toBe(200)
		expect(((await confirm.json()) as any).redemption.state).toBe('confirmed')
		// A repeat of the same decision is the first result.
		const again = await call(
			'POST',
			`/redemptions/${body.redemption.id}/confirm`,
			writer,
		)
		expect(again.status).toBe(200)
		expect(((await again.json()) as any).replayed).toBe(true)
		// A confirmed redemption cannot be cancelled: no points come back.
		const cancel = await call(
			'POST',
			`/redemptions/${body.redemption.id}/cancel`,
			writer,
		)
		expect(cancel.status).toBe(409)
		expect(((await cancel.json()) as any).error).toBe('redemption_decided')
		expect(await balance('c1')).toMatchObject({ balance: 70 })
		const db = await getTenantDb(ORG_A)
		const ledger = await db
			.select()
			.from(loyaltyLedger)
			.orderBy(asc(loyaltyLedger.createdAt), asc(loyaltyLedger.id))
		expect(ledger.filter((l) => l.type === 'redeem_hold')).toMatchObject([
			{
				points: -50,
				balanceAfter: 70,
				source: 'reward',
				sourceRef: body.redemption.id,
				idempotencyKey: `redeem:${body.redemption.id}:hold`,
			},
		])
		expect(ledger.some((l) => l.type === 'redeem_release')).toBe(false)
	})

	it('cancel returns the points once, without counting them as earned', async () => {
		const id = await rewardId()
		await give('c1', 60, 'give-00001')
		const held = (await (await redeem('c1', id, 'redeem-0001')).json()) as any
		expect(held.balance).toBe(10)
		const path = `/redemptions/${held.redemption.id}/cancel`
		const first = await call('POST', path, writer)
		expect(first.status).toBe(200)
		expect(await first.json()).toMatchObject({
			balance: 60,
			replayed: false,
			redemption: { state: 'cancelled' },
		})
		const second = await call('POST', path, writer)
		expect(((await second.json()) as any).replayed).toBe(true)
		expect(await balance('c1')).toMatchObject({
			balance: 60,
			lifetimeEarned: 60,
		})
		// A cancelled redemption cannot be confirmed.
		const confirm = await call(
			'POST',
			`/redemptions/${held.redemption.id}/confirm`,
			writer,
		)
		expect(confirm.status).toBe(409)
		const db = await getTenantDb(ORG_A)
		const releases = (await db.select().from(loyaltyLedger)).filter(
			(l) => l.type === 'redeem_release',
		)
		expect(releases).toHaveLength(1)
		expect(releases[0]).toMatchObject({ points: 50, balanceAfter: 60 })
	})

	it('refuses a hold the balance cannot cover and leaves nothing behind', async () => {
		const id = await rewardId()
		await give('c1', 49, 'give-00001')
		const res = await redeem('c1', id, 'redeem-0001')
		expect(res.status).toBe(409)
		expect(((await res.json()) as any).error).toBe('insufficient_balance')
		const db = await getTenantDb(ORG_A)
		expect(await db.select().from(loyaltyRedemptions)).toHaveLength(0)
		expect(await balance('c1')).toMatchObject({ balance: 49 })
		// A customer with no account at all leaves no empty account row either.
		const none = await redeem('c2', id, 'redeem-0002')
		expect(none.status).toBe(409)
		expect(await balance('c2')).toBeUndefined()
	})

	it('replays the same key and refuses the key for something else', async () => {
		const id = await rewardId()
		const other = await rewardId({ name: 'Sticker', pointsCost: 5 })
		await give('c1', 200, 'give-00001')
		await give('c2', 200, 'give-00002')
		const first = (await (await redeem('c1', id, 'redeem-0001')).json()) as any
		const replay = await redeem('c1', id, 'redeem-0001')
		expect(replay.status).toBe(200)
		const replayed = (await replay.json()) as any
		expect(replayed).toMatchObject({ replayed: true, balance: 150 })
		expect(replayed.redemption.id).toBe(first.redemption.id)
		expect((await redeem('c2', id, 'redeem-0001')).status).toBe(409)
		expect((await redeem('c1', other, 'redeem-0001')).status).toBe(409)
		expect(await balance('c1')).toMatchObject({ balance: 150 })
		// An archived reward is not redeemable, but an old key still replays.
		await call('PUT', `/rewards/${id}`, writer, {
			name: 'Free drink',
			description: null,
			pointsCost: 50,
			status: 'archived',
		})
		const archived = await redeem('c1', id, 'redeem-0003')
		expect(archived.status).toBe(409)
		expect(((await archived.json()) as any).error).toBe('reward_archived')
		expect((await redeem('c1', id, 'redeem-0001')).status).toBe(200)
	})

	it('two requests with one key hold the points once', async () => {
		const id = await rewardId()
		await give('c1', 200, 'give-00001')
		const [a, b] = await Promise.all([
			redeem('c1', id, 'redeem-0001'),
			redeem('c1', id, 'redeem-0001'),
		])
		expect([a.status, b.status].sort()).toEqual([200, 201])
		expect(await balance('c1')).toMatchObject({ balance: 150 })
		const db = await getTenantDb(ORG_A)
		expect(await db.select().from(loyaltyRedemptions)).toHaveLength(1)
	})

	it('overlapping redemptions cannot spend the same points twice', async () => {
		const id = await rewardId()
		await give('c1', 60, 'give-00001')
		const results = await Promise.all(
			['redeem-0001', 'redeem-0002', 'redeem-0003'].map((key) =>
				redeem('c1', id, key),
			),
		)
		expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409])
		expect(await balance('c1')).toMatchObject({ balance: 10 })
	})

	it('overlapping decisions change the redemption once', async () => {
		const id = await rewardId()
		await give('c1', 60, 'give-00001')
		const held = (await (await redeem('c1', id, 'redeem-0001')).json()) as any
		const rid = held.redemption.id
		const results = await Promise.all([
			call('POST', `/redemptions/${rid}/cancel`, writer),
			call('POST', `/redemptions/${rid}/confirm`, writer),
			call('POST', `/redemptions/${rid}/cancel`, writer),
		])
		const final = (await (
			await call('GET', '/redemptions', reader)
		).json()) as any
		const state = final.redemptions[0].state
		expect(['confirmed', 'cancelled']).toContain(state)
		// Points came back exactly when it was cancelled.
		expect((await balance('c1'))?.balance).toBe(state === 'cancelled' ? 60 : 10)
		expect(results.filter((r) => r.status === 200).length).toBeGreaterThan(0)
	})

	it('needs an active program to hold, but not to confirm or cancel', async () => {
		const id = await rewardId()
		await give('c1', 200, 'give-00001')
		const held = (await (await redeem('c1', id, 'redeem-0001')).json()) as any
		const second = (await (await redeem('c1', id, 'redeem-0002')).json()) as any
		await call('PUT', '/program', writer, { ...PROGRAM, status: 'paused' })
		const refused = await redeem('c1', id, 'redeem-0003')
		expect(refused.status).toBe(409)
		expect(((await refused.json()) as any).error).toBe('program_inactive')
		expect(
			(await call('POST', `/redemptions/${held.redemption.id}/confirm`, writer))
				.status,
		).toBe(200)
		expect(
			(
				await call(
					'POST',
					`/redemptions/${second.redemption.id}/cancel`,
					writer,
				)
			).status,
		).toBe(200)
	})

	it('returns held points even when the balance grew to the limit meanwhile', async () => {
		const id = await rewardId({ pointsCost: 100 })
		const db = await getTenantDb(ORG_A)
		await give('c1', 100, 'give-00001')
		const held = (await (await redeem('c1', id, 'redeem-0001')).json()) as any
		await db
			.update(loyaltyAccounts)
			.set({ balance: 10_000_000 })
			.where(eq(loyaltyAccounts.customerId, 'c1'))
		const cancel = await call(
			'POST',
			`/redemptions/${held.redemption.id}/cancel`,
			writer,
		)
		expect(cancel.status).toBe(200)
		expect((await balance('c1'))?.balance).toBe(10_000_100)
	})

	it('keeps the price a customer paid when the reward changes later', async () => {
		const id = await rewardId()
		await give('c1', 200, 'give-00001')
		const held = (await (await redeem('c1', id, 'redeem-0001')).json()) as any
		await call('PUT', `/rewards/${id}`, writer, {
			name: 'Renamed',
			description: null,
			pointsCost: 500,
			status: 'active',
		})
		const cancel = (await (
			await call('POST', `/redemptions/${held.redemption.id}/cancel`, writer)
		).json()) as any
		expect(cancel).toMatchObject({
			balance: 200,
			redemption: { rewardName: 'Free drink', points: 50 },
		})
	})

	it('lists the queue by state and shows redemptions on the customer', async () => {
		const id = await rewardId()
		await give('c1', 200, 'give-00001')
		const a = (await (await redeem('c1', id, 'redeem-0001')).json()) as any
		await redeem('c1', id, 'redeem-0002')
		await call('POST', `/redemptions/${a.redemption.id}/confirm`, writer)
		const held = (await (
			await call('GET', '/redemptions?state=held', reader)
		).json()) as any
		expect(held.total).toBe(1)
		expect(held.redemptions).toHaveLength(1)
		const all = (await (
			await call('GET', '/redemptions', reader)
		).json()) as any
		expect(all.total).toBe(2)
		expect((await call('GET', '/redemptions?state=weird', reader)).status).toBe(
			400,
		)
		const member = (await (
			await call('GET', '/members/c1', reader)
		).json()) as any
		expect(member.member.redemptions).toHaveLength(2)
		expect(member.member.history.map((h: any) => h.type)).toContain(
			'redeem_hold',
		)
	})

	it('rejects bad ids and bodies, and unknown customers and redemptions', async () => {
		const id = await rewardId()
		expect(
			(await call('POST', '/members/c1/redemptions', writer, { rewardId: id }))
				.status,
		).toBe(400)
		expect((await redeem('c1', 'bad id!', 'redeem-0001')).status).toBe(400)
		expect((await redeem('nobody', id, 'redeem-0001')).status).toBe(404)
		expect((await redeem('c1', 'missing', 'redeem-0002')).status).toBe(404)
		expect(
			(await call('POST', '/redemptions/missing/confirm', writer)).status,
		).toBe(404)
		expect(
			(await call('POST', '/redemptions/bad id!/cancel', writer)).status,
		).toBe(400)
	})

	it('does not reach another organization', async () => {
		const id = await rewardId()
		const other = await mint({ canUpdate: true }, ORG_B)
		expect(
			((await (await call('GET', '/rewards', other)).json()) as any).rewards,
		).toEqual([])
		expect((await call('PUT', '/program', other, PROGRAM)).status).toBe(200)
		const crossed = await redeem('c1', id, 'redeem-0001', other)
		expect(crossed.status).toBe(404)
		expect(((await crossed.json()) as any).error).toBe('reward_not_found')
	})

	it('records a member-initiated redemption through the service', async () => {
		const id = await rewardId()
		await give('c1', 100, 'give-00001')
		const db = await getTenantDb(ORG_A)
		const result = await redeemReward(db, {
			customerId: 'c1',
			rewardId: id,
			idempotencyKey: 'member-0001',
			initiator: 'member',
			actor: 'c1',
			now: Date.now(),
		})
		expect(result.ok && result.value.redemption.initiator).toBe('member')
		if (!result.ok) throw new Error('expected ok')
		const decided = await decideRedemption(db, {
			redemptionId: result.value.redemption.id,
			decision: 'confirm',
			actor: 'user-1',
			now: Date.now(),
		})
		expect(decided.ok && decided.value.redemption.state).toBe('confirmed')
	})

	it('caps the catalog size', async () => {
		const db = await getTenantDb(ORG_A)
		await db.insert(loyaltyRewards).values(
			Array.from({ length: 200 }, (_, i) => ({
				name: `Reward ${i}`,
				pointsCost: 1,
			})),
		)
		const res = await addReward()
		expect(res.status).toBe(409)
		expect(((await res.json()) as any).error).toBe('reward_limit')
	})

	it('a retried create with the same id is one reward', async () => {
		const body = { id: 'reward-0001', name: 'Mug', pointsCost: 90 }
		const first = await addReward(body)
		expect(first.status).toBe(201)
		const again = await addReward(body)
		expect(again.status).toBe(200)
		expect(((await again.json()) as any).reward.id).toBe('reward-0001')
		const clash = await addReward({ ...body, pointsCost: 91 })
		expect(clash.status).toBe(409)
		expect(((await clash.json()) as any).error).toBe('idempotency_conflict')
		const both = await Promise.all([
			addReward({ id: 'reward-0002' }),
			addReward({ id: 'reward-0002' }),
		])
		expect(both.map((r) => r.status).sort()).toEqual([200, 201])
		const list = (await (await call('GET', '/rewards', reader)).json()) as any
		expect(list.rewards).toHaveLength(2)
	})

	it('can hold points from a balance above the limit', async () => {
		const id = await rewardId({ pointsCost: 100 })
		await give('c1', 100, 'give-00001')
		const db = await getTenantDb(ORG_A)
		await db
			.update(loyaltyAccounts)
			.set({ balance: 10_000_500 })
			.where(eq(loyaltyAccounts.customerId, 'c1'))
		const res = await redeem('c1', id, 'redeem-0001')
		expect(res.status).toBe(201)
		expect((await balance('c1'))?.balance).toBe(10_000_400)
	})

	it('keeps an old held redemption on the customer beyond the recent cap', async () => {
		const id = await rewardId({ pointsCost: 1 })
		await give('c1', 100, 'give-00001')
		const first = (await (await redeem('c1', id, 'redeem-0001')).json()) as any
		const db = await getTenantDb(ORG_A)
		await db.insert(loyaltyRedemptions).values(
			Array.from({ length: 60 }, (_, i) => ({
				customerId: 'c1',
				rewardId: id,
				rewardName: 'Free drink',
				points: 1,
				initiator: 'operator' as const,
				idempotencyKey: `bulk-${String(i).padStart(4, '0')}`,
				createdBy: 'user-1',
				createdAt: Date.now() + 1000 + i,
			})),
		)
		// Decide the bulk rows so only the first one is still held.
		await db
			.update(loyaltyRedemptions)
			.set({ state: 'cancelled', decidedBy: 'user-1', decidedAt: 1 })
			.where(like(loyaltyRedemptions.idempotencyKey, 'bulk-%'))
		const member = (await (
			await call('GET', '/members/c1', reader)
		).json()) as any
		expect(
			member.member.redemptions.some((r: any) => r.id === first.redemption.id),
		).toBe(true)
	})

	it('limits the redemptions one customer may hold at once', async () => {
		const id = await rewardId({ pointsCost: 1 })
		await give('c1', 100, 'give-00001')
		for (let n = 0; n < 50; n++) {
			const key = `redeem-${String(n).padStart(4, '0')}`
			expect((await redeem('c1', id, key)).status).toBe(201)
		}
		const res = await redeem('c1', id, 'redeem-9999')
		expect(res.status).toBe(409)
		expect(((await res.json()) as any).error).toBe('too_many_holds')
	})

	it('erases a customer redemptions with the customer', async () => {
		const id = await rewardId()
		await give('c1', 100, 'give-00001')
		await give('c2', 100, 'give-00002')
		await redeem('c1', id, 'redeem-0001')
		await redeem('c2', id, 'redeem-0002')
		const db = await getTenantDb(ORG_A)
		await erasePerson(db, { customerId: 'c1' }, { actorId: 'user-1' })
		const rows = await db.select().from(loyaltyRedemptions)
		expect(rows.map((r) => r.customerId)).toEqual(['c2'])
		// The reward itself is catalog data and stays.
		expect(await db.select().from(loyaltyRewards)).toHaveLength(1)
	})
})
