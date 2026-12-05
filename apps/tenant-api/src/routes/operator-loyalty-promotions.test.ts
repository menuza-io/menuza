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
	loyaltyTiers,
	provisionTenantDb,
} from '@repo/tenant-db'
import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	clearLoyaltyEarnSources,
	registerLoyaltyEarnSource,
	type LoyaltyEarnFacts,
} from '../services/loyalty-earn-sources.ts'
import { earnFromSource } from '../services/loyalty-service.ts'
import { loyaltyOperatorRoutes } from './operator-loyalty.ts'

const ORG_A = 'clw9x0a12000008l00test95'
const ORG_B = 'clw9x0a12000008l00test96'
const secret = 'test-operator-secret-123456789'
const NOON = Date.UTC(2026, 5, 1, 12)

const PROGRAM = {
	status: 'active',
	unitLabel: 'points',
	earnMethod: 'spend',
	earnPoints: 1,
	earnPerMinor: 100,
	currency: 'USD',
	minimumSpendMinor: 0,
	timeZone: 'UTC',
	welcomePoints: 0,
}

const PROMO = {
	name: 'Double points',
	kind: 'multiplier',
	value: 20000,
	startsAt: null,
	endsAt: null,
	enabled: true,
	maxPoints: null,
}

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

describe('loyalty promotions', () => {
	let tempDir: string
	let app: Hono
	let writer: string
	let reader: string
	const events = new Map<string, LoyaltyEarnFacts>()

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
	const create = async (changes: Record<string, unknown> = {}) => {
		const res = await call('POST', '/promotions', writer, {
			...PROMO,
			...changes,
		})
		expect(res.status).toBe(201)
		return ((await res.json()) as { promotion: { id: string } }).promotion
	}
	const sale = (ref: string, changes: Partial<LoyaltyEarnFacts> = {}) => {
		events.set(ref, {
			customerId: 'c1',
			occurredAt: NOON,
			amountMinor: 2550,
			currency: 'USD',
			state: 'completed',
			...changes,
		})
	}
	const earn = async (ref: string) => {
		const db = await getTenantDb(ORG_A)
		const result = await earnFromSource(db, {
			source: 'shop_order',
			sourceRef: ref,
			now: NOON,
		})
		if (!result.ok) throw new Error(result.code)
		return result.value
	}
	const rows = async () =>
		(await (await getTenantDb(ORG_A)).select().from(loyaltyLedger)).sort(
			(a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey),
		)

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-promo-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		process.env.JWT_SECRET = secret
		process.env.TENANT_OPERATOR_TOKEN = secret
		await provisionTenantDb(ORG_A)
		await provisionTenantDb(ORG_B)
		await (
			await getTenantDb(ORG_A)
		)
			.insert(customers)
			.values([{ id: 'c1', name: 'Ada', phone: '+15550001' }])
		events.clear()
		clearLoyaltyEarnSources()
		registerLoyaltyEarnSource({
			type: 'shop_order',
			read: async (_db, ref) => events.get(ref) ?? null,
		})
		app = new Hono()
		app.route('/operator/loyalty', loyaltyOperatorRoutes)
		writer = await mint({ canUpdate: true })
		reader = await mint()
		expect((await call('PUT', '/program', writer, PROGRAM)).status).toBe(200)
	})

	afterEach(async () => {
		clearLoyaltyEarnSources()
		await destroyTenantDb(ORG_A).catch(() => {})
		await destroyTenantDb(ORG_B).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it('refuses every route without the right token and writes without canUpdate', async () => {
		for (const token of [
			null,
			await mint({ loyalty: undefined, canUpdate: true }),
			await mint({ area: 'marketing', canUpdate: true }),
		]) {
			expect((await call('GET', '/promotions', token)).status).toBe(401)
			expect((await call('POST', '/promotions', token, PROMO)).status).toBe(401)
		}
		expect((await call('GET', '/promotions', reader)).status).toBe(200)
		expect((await call('POST', '/promotions', reader, PROMO)).status).toBe(403)
		expect((await call('DELETE', '/promotions/abcdefgh', reader)).status).toBe(
			403,
		)
	})

	it('creates, lists, edits and deletes, and rejects bad input', async () => {
		const made = await create()
		const list = (await (await call('GET', '/promotions', reader)).json()) as {
			promotions: { id: string; name: string }[]
		}
		expect(list.promotions.map((p) => p.id)).toEqual([made.id])
		const edited = await call('PUT', `/promotions/${made.id}`, writer, {
			...PROMO,
			name: 'Triple',
			value: 30000,
			maxPoints: 50,
		})
		expect(edited.status).toBe(200)
		expect(await edited.json()).toMatchObject({
			promotion: { name: 'Triple', value: 30000, maxPoints: 50 },
		})
		for (const bad of [
			{ value: 10000 },
			{ value: 100001 },
			{ value: 1.5 },
			{ kind: 'bonus', value: 100001 },
			{ kind: 'bonus', value: 0 },
			{ name: '  ' },
			{ startsAt: 5, endsAt: 5 },
			{ startsAt: Number.MAX_SAFE_INTEGER },
			{ maxPoints: 0 },
		]) {
			expect(
				(await call('POST', '/promotions', writer, { ...PROMO, ...bad }))
					.status,
			).toBe(400)
		}
		expect(
			(await call('PUT', '/promotions/missing1', writer, PROMO)).status,
		).toBe(404)
		expect(
			(await call('DELETE', `/promotions/${made.id}`, writer)).status,
		).toBe(200)
		expect(
			(await call('DELETE', `/promotions/${made.id}`, writer)).status,
		).toBe(404)
	})

	it('keeps a retried create with the same id as one promotion', async () => {
		const body = { ...PROMO, id: 'promo-12345678' }
		expect((await call('POST', '/promotions', writer, body)).status).toBe(201)
		expect((await call('POST', '/promotions', writer, body)).status).toBe(200)
		const conflict = await call('POST', '/promotions', writer, {
			...body,
			value: 30000,
		})
		expect(conflict.status).toBe(409)
		expect(((await conflict.json()) as { error: string }).error).toBe(
			'idempotency_conflict',
		)
	})

	it('caps the list at 25 and keeps organizations apart', async () => {
		for (let i = 0; i < 25; i++) await create({ name: `P${i}` })
		const full = await call('POST', '/promotions', writer, PROMO)
		expect(full.status).toBe(409)
		expect(((await full.json()) as { error: string }).error).toBe(
			'promotion_limit',
		)
		const other = await mint({ canUpdate: true }, ORG_B)
		const list = (await (await call('GET', '/promotions', other)).json()) as {
			promotions: unknown[]
		}
		expect(list.promotions).toEqual([])
	})

	it('pays a multiplier as its own ledger line on top of the earn', async () => {
		await create()
		sale('o1')
		const result = await earn('o1')
		// $25.50 earns 25; 2x adds 25 as a separate row.
		expect(result).toMatchObject({
			outcome: 'earned',
			points: 25,
			balance: 50,
			promotion: { name: 'Double points', points: 25 },
		})
		const all = await rows()
		expect(all.map((r) => [r.type, r.points, r.idempotencyKey])).toEqual([
			['earn', 25, 'earn:shop_order:o1'],
			['promotion', 25, 'promo:earn:shop_order:o1'],
		])
		const bonus = all.find((r) => r.type === 'promotion')!
		expect(bonus.source).toBe('promotion')
		expect(bonus.sourceRef).toMatch(/\S/)
		const [account] = await (
			await getTenantDb(ORG_A)
		)
			.select()
			.from(loyaltyAccounts)
		expect(account).toMatchObject({ balance: 50, lifetimeEarned: 50 })
	})

	it('is idempotent: a replay pays nothing more and reports the same bonus', async () => {
		await create()
		sale('o1')
		await earn('o1')
		const again = await earn('o1')
		expect(again).toMatchObject({
			replayed: true,
			balance: 50,
			promotion: { points: 25, name: 'Double points' },
		})
		expect(await rows()).toHaveLength(2)
	})

	it('a replay keeps its answer after the promotion is edited or deleted', async () => {
		const made = await create()
		sale('o1')
		await earn('o1')
		await call('PUT', `/promotions/${made.id}`, writer, {
			...PROMO,
			value: 50000,
		})
		await call('DELETE', `/promotions/${made.id}`, writer)
		const again = await earn('o1')
		expect(again).toMatchObject({ replayed: true, balance: 50 })
		expect(again.outcome === 'earned' && again.promotion?.points).toBe(25)
		expect(await rows()).toHaveLength(2)
	})

	it('pays a flat bonus, honours the time window by event time, and ignores disabled ones', async () => {
		await create({ name: 'Flat', kind: 'bonus', value: 7, startsAt: NOON })
		await create({
			name: 'Off',
			kind: 'bonus',
			value: 900,
			enabled: false,
		})
		sale('before', { occurredAt: NOON - 1 })
		sale('at', { occurredAt: NOON })
		expect(await earn('before')).toMatchObject({ promotion: null })
		expect(await earn('at')).toMatchObject({
			points: 25,
			balance: 57,
			promotion: { name: 'Flat', points: 7 },
		})
		// The end is exclusive.
		await create({ name: 'Ends', kind: 'bonus', value: 3, endsAt: NOON + 1000 })
		sale('inside', { occurredAt: NOON + 999 })
		sale('after', { occurredAt: NOON + 1000, amountMinor: 100 })
		expect(await earn('inside')).toMatchObject({
			promotion: { name: 'Flat', points: 7 },
		})
		expect(await earn('after')).toMatchObject({
			promotion: { name: 'Flat', points: 7 },
		})
	})

	it('does not stack: the largest bonus wins, the first created wins a tie, and the cap applies', async () => {
		await create({ name: 'Small', kind: 'bonus', value: 5 })
		await create({ name: 'Cap', value: 30000, maxPoints: 10 })
		await create({ name: 'Big', kind: 'bonus', value: 40 })
		sale('o1')
		expect(await earn('o1')).toMatchObject({
			balance: 65,
			promotion: { name: 'Big', points: 40 },
		})
		const all = await rows()
		expect(all.filter((r) => r.type === 'promotion')).toHaveLength(1)
		sale('o2', { amountMinor: 100 })
		// A 1-point earn: Big (40) still wins over Small (5) and Cap (capped 10).
		expect(await earn('o2')).toMatchObject({
			promotion: { name: 'Big', points: 40 },
		})
	})

	it('breaks a tie in favour of the promotion created first', async () => {
		const first = await create({ name: 'First', kind: 'bonus', value: 9 })
		await new Promise((resolve) => setTimeout(resolve, 5))
		await create({ name: 'Second', kind: 'bonus', value: 9 })
		sale('o1')
		const result = await earn('o1')
		expect(result.outcome === 'earned' && result.promotion?.id).toBe(first.id)
	})

	it('works from the points after the tier multiplier', async () => {
		const db = await getTenantDb(ORG_A)
		await db.insert(loyaltyTiers).values({
			name: 'Gold',
			threshold: 1,
			multiplierBp: 20000,
			createdAt: NOON,
		})
		await db
			.insert(loyaltyAccounts)
			.values({ customerId: 'c1', balance: 5, lifetimeEarned: 5 })
		await create({ value: 15000 })
		sale('o1')
		// 25 x 2 (tier) = 50; 1.5x adds 25.
		expect(await earn('o1')).toMatchObject({
			points: 50,
			balance: 80,
			promotion: { points: 25 },
		})
	})

	it('pays nothing on a skipped event, a paused program or a full balance', async () => {
		await create({ kind: 'bonus', value: 10 })
		sale('small', { amountMinor: 50 })
		expect(await earn('small')).toMatchObject({
			outcome: 'skipped',
			reason: 'below_minimum',
		})
		expect(await rows()).toHaveLength(0)
		await call('PUT', '/program', writer, { ...PROGRAM, status: 'paused' })
		sale('o1')
		expect(await earn('o1')).toMatchObject({ outcome: 'skipped' })
		expect(await rows()).toHaveLength(0)
		await call('PUT', '/program', writer, PROGRAM)
		// 30 points of room: the earn takes 25, the bonus is cut to the room left.
		const db = await getTenantDb(ORG_A)
		await db
			.insert(loyaltyAccounts)
			.values({ customerId: 'c1', balance: 10_000_000 - 30, lifetimeEarned: 0 })
		expect(await earn('o1')).toMatchObject({
			points: 25,
			balance: 10_000_000,
			promotion: { points: 5 },
		})
		const [account] = await db
			.select()
			.from(loyaltyAccounts)
			.where(eq(loyaltyAccounts.customerId, 'c1'))
		expect(account!.balance).toBe(10_000_000)
	})

	it('clamps a multiplier bonus when the balance is one point under the limit', async () => {
		const db = await getTenantDb(ORG_A)
		await db
			.insert(loyaltyAccounts)
			.values({ customerId: 'c1', balance: 10_000_000 - 26, lifetimeEarned: 0 })
		await create()
		sale('o1')
		// The earn (25) leaves room for exactly 1 bonus point of the 25 asked.
		expect(await earn('o1')).toMatchObject({
			points: 25,
			balance: 10_000_000,
			promotion: { points: 1 },
		})
		const [account] = await db.select().from(loyaltyAccounts)
		expect(account!.balance).toBe(10_000_000)
	})

	it('replays with a null name once the promotion is deleted', async () => {
		const made = await create()
		sale('o1')
		await earn('o1')
		await call('DELETE', `/promotions/${made.id}`, writer)
		const again = await earn('o1')
		expect(again.outcome === 'earned' && again.promotion).toMatchObject({
			id: made.id,
			name: null,
			points: 25,
		})
	})

	it('reads the promotions again inside the transaction (an edit before the earn is seen)', async () => {
		const made = await create({ kind: 'bonus', value: 10 })
		sale('o1')
		await call('PUT', `/promotions/${made.id}`, writer, {
			...PROMO,
			kind: 'bonus',
			value: 11,
		})
		expect(await earn('o1')).toMatchObject({ promotion: { points: 11 } })
	})
})
