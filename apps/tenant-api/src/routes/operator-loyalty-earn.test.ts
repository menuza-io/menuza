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
	loyaltyProgram,
	provisionTenantDb,
} from '@repo/tenant-db'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
	clearLoyaltyEarnSources,
	registerLoyaltyEarnSource,
	type LoyaltyEarnFacts,
} from '../services/loyalty-earn-sources.ts'
import { earnFromSource } from '../services/loyalty-service.ts'
import { erasePerson } from '../services/person-erasure-service.ts'
import { loyaltyOperatorRoutes } from './operator-loyalty.ts'

const ORG_A = 'clw9x0a12000008l00test91'
const ORG_B = 'clw9x0a12000008l00test92'
const secret = 'test-operator-secret-123456789'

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

describe('loyalty earning rules and sources', () => {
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
	const program = (changes: Record<string, unknown> = {}, token = writer) =>
		call('PUT', '/program', token, { ...PROGRAM, ...changes })
	const earn = (sourceRef: string, source = 'shop_order', token = writer) =>
		call('POST', '/earn', token, { source, sourceRef })
	const sale = (
		ref: string,
		changes: Partial<LoyaltyEarnFacts> = {},
	): LoyaltyEarnFacts => {
		const facts: LoyaltyEarnFacts = {
			customerId: 'c1',
			occurredAt: Date.UTC(2026, 5, 1, 12),
			amountMinor: 2550,
			currency: 'USD',
			state: 'completed',
			...changes,
		}
		events.set(ref, facts)
		return facts
	}
	const ledger = async () =>
		(await getTenantDb(ORG_A)).select().from(loyaltyLedger)

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenant-api-earn-'))
		process.env.TENANT_DB_DIR = tempDir
		process.env.DATA_REGION = 'us'
		process.env.AUTH_HMAC_SECRET = 'test-hmac-secret-123456789'
		process.env.JWT_SECRET = secret
		process.env.TENANT_OPERATOR_TOKEN = secret
		await provisionTenantDb(ORG_A)
		await provisionTenantDb(ORG_B)
		await (await getTenantDb(ORG_A)).insert(customers).values([
			{ id: 'c1', name: 'Ada', phone: '+15550001' },
			{ id: 'c2', name: 'Grace', phone: '+15550002' },
		])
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
		expect((await program()).status).toBe(200)
	})

	afterEach(async () => {
		clearLoyaltyEarnSources()
		await destroyTenantDb(ORG_A).catch(() => {})
		await destroyTenantDb(ORG_B).catch(() => {})
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	it('refuses earn, enroll and source routes without the right token', async () => {
		for (const token of [
			null,
			await mint({ loyalty: undefined, canUpdate: true }),
			await mint({ area: 'marketing', canUpdate: true }),
		]) {
			expect((await earn('o1', 'shop_order', token as string)).status).toBe(401)
			expect((await call('GET', '/earn/sources', token)).status).toBe(401)
			expect((await call('POST', '/members/c1/welcome', token)).status).toBe(
				401,
			)
		}
		expect((await earn('o1', 'shop_order', reader)).status).toBe(403)
		expect((await call('POST', '/members/c1/welcome', reader)).status).toBe(403)
		expect((await call('GET', '/earn/sources', reader)).status).toBe(200)
	})

	it('lists the registered source types', async () => {
		const body = await (await call('GET', '/earn/sources', reader)).json()
		expect(body.sources).toEqual(['shop_order'])
	})

	it('validates the program rule', async () => {
		expect((await program({ earnPoints: 0 })).status).toBe(400)
		expect((await program({ earnPerMinor: 0 })).status).toBe(400)
		expect((await program({ currency: 'usd' })).status).toBe(400)
		expect((await program({ currency: null })).status).toBe(400)
		expect((await program({ timeZone: 'Mars/Base' })).status).toBe(400)
		expect((await program({ welcomePoints: -1 })).status).toBe(400)
		expect((await program({ earnMethod: 'items' })).status).toBe(400)
		// A visit rule needs no currency.
		expect(
			(await program({ earnMethod: 'visit', currency: null })).status,
		).toBe(200)
		const saved = await (await call('GET', '/program', reader)).json()
		expect(saved.program).toMatchObject({
			earnMethod: 'visit',
			currency: null,
			timeZone: 'UTC',
		})
	})

	it('earns points per spend, rounded down once per event', async () => {
		await program({ earnPoints: 3, earnPerMinor: 1000 })
		sale('o1', { amountMinor: 2550 })
		const res = await earn('o1')
		expect(res.status).toBe(201)
		const body = await res.json()
		expect(body).toMatchObject({
			outcome: 'earned',
			points: 7,
			balance: 7,
			replayed: false,
		})
		const [row] = await ledger()
		expect(row).toMatchObject({
			type: 'earn',
			points: 7,
			source: 'shop_order',
			sourceRef: 'o1',
			actor: 'system',
			reason: null,
		})
	})

	it('is idempotent: reporting one event twice earns once', async () => {
		sale('o1')
		expect((await earn('o1')).status).toBe(201)
		// The source changing afterwards cannot rewrite the first answer.
		sale('o1', { amountMinor: 999_999 })
		const again = await earn('o1')
		expect(again.status).toBe(200)
		expect(await again.json()).toMatchObject({
			outcome: 'earned',
			points: 25,
			replayed: true,
		})
		expect(await ledger()).toHaveLength(1)
	})

	it('earns once when the same event is reported at the same time', async () => {
		sale('o1')
		const db = await getTenantDb(ORG_A)
		const results = await Promise.all(
			Array.from({ length: 5 }, () =>
				earnFromSource(db, { source: 'shop_order', sourceRef: 'o1', now: 1 }),
			),
		)
		expect(results.every((r) => r.ok)).toBe(true)
		expect(await ledger()).toHaveLength(1)
		const [account] = await db.select().from(loyaltyAccounts)
		expect(account?.balance).toBe(25)
	})

	it('skips, and writes nothing, for events that cannot earn', async () => {
		await program({ minimumSpendMinor: 5000 })
		sale('small', { amountMinor: 4999 })
		sale('euro', { currency: 'EUR', amountMinor: 90_000 })
		sale('guest', { customerId: null, amountMinor: 90_000 })
		sale('gone', { customerId: 'nobody', amountMinor: 90_000 })
		sale('void', { state: 'cancelled', amountMinor: 90_000 })
		const reasons: Record<string, string> = {
			small: 'below_minimum',
			euro: 'currency_mismatch',
			guest: 'no_customer',
			gone: 'no_customer',
			void: 'cancelled',
		}
		for (const [ref, reason] of Object.entries(reasons)) {
			const res = await earn(ref)
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({ outcome: 'skipped', reason })
		}
		expect(await ledger()).toHaveLength(0)
		// At the minimum it earns.
		sale('exact', { amountMinor: 5000 })
		expect((await earn('exact')).status).toBe(201)
	})

	it('skips while the program is paused and when no currency is set', async () => {
		sale('o1')
		await program({ status: 'paused' })
		expect(await (await earn('o1')).json()).toEqual({
			outcome: 'skipped',
			reason: 'program_inactive',
		})
		// A spend rule with no currency never earns (forced: the API refuses it).
		await program()
		const db = await getTenantDb(ORG_A)
		await db.update(loyaltyProgram).set({ currency: null })
		expect(await (await earn('o1')).json()).toEqual({
			outcome: 'skipped',
			reason: 'currency_mismatch',
		})
	})

	it('answers 404 or 409 for unknown sources, missing and open events', async () => {
		const unknown = await earn('o1', 'ghost_source')
		expect(unknown.status).toBe(404)
		expect((await unknown.json()).error).toBe('unknown_source')
		const missing = await earn('nope')
		expect(missing.status).toBe(404)
		expect((await missing.json()).error).toBe('source_event_not_found')
		sale('pending', { state: 'open' })
		const open = await earn('pending')
		expect(open.status).toBe(409)
		expect((await open.json()).error).toBe('source_event_open')
		expect(
			(
				await call('POST', '/earn', writer, {
					source: 'Bad Type',
					sourceRef: 'x',
				})
			).status,
		).toBe(400)
		expect(
			(
				await call('POST', '/earn', writer, {
					source: 'shop_order',
					sourceRef: '',
				})
			).status,
		).toBe(400)
		expect(await ledger()).toHaveLength(0)
	})

	it('never takes the amount or customer from the request', async () => {
		sale('o1', { amountMinor: 100 })
		const res = await call('POST', '/earn', writer, {
			source: 'shop_order',
			sourceRef: 'o1',
			amountMinor: 9_999_999,
			customerId: 'c2',
			points: 500,
		})
		expect(await res.json()).toMatchObject({ points: 1 })
		expect((await ledger())[0]?.customerId).toBe('c1')
	})

	it('gives one visit point per customer per local day', async () => {
		await program({
			earnMethod: 'visit',
			earnPoints: 5,
			currency: null,
			timeZone: 'Pacific/Auckland',
		})
		// 20:00 UTC on 1 June is 08:00 on 2 June in Auckland; 11:00 UTC on
		// 2 June is 23:00 the same Auckland day, so the two are one visit day.
		sale('v1', { occurredAt: Date.UTC(2026, 5, 1, 20) })
		sale('v2', { occurredAt: Date.UTC(2026, 5, 2, 11) })
		sale('v3', { occurredAt: Date.UTC(2026, 5, 2, 13) })
		expect((await earn('v1')).status).toBe(201)
		const second = await earn('v2')
		expect(await second.json()).toEqual({
			outcome: 'skipped',
			reason: 'already_visited_today',
		})
		expect((await earn('v3')).status).toBe(201)
		expect(await ledger()).toHaveLength(2)
	})

	it('has the database refuse a second visit on one day', async () => {
		const db = await getTenantDb(ORG_A)
		const row = (key: string) => ({
			customerId: 'c1',
			type: 'earn' as const,
			points: 1,
			balanceAfter: 1,
			earnDay: '2026-06-01',
			idempotencyKey: key,
			actor: 'system',
		})
		await db.insert(loyaltyLedger).values(row('k1'))
		await expect(db.insert(loyaltyLedger).values(row('k2'))).rejects.toThrow()
	})

	it('grants the welcome bonus once, with the first qualifying event', async () => {
		await program({ welcomePoints: 50 })
		sale('o1')
		sale('o2')
		const first = await (await earn('o1')).json()
		expect(first).toMatchObject({ points: 25, welcomePoints: 50, balance: 75 })
		const second = await (await earn('o2')).json()
		expect(second).toMatchObject({ points: 25, welcomePoints: 0, balance: 100 })
		const rows = await ledger()
		expect(rows.map((r) => r.type).sort()).toEqual(['earn', 'earn', 'welcome'])
		expect(rows.find((r) => r.type === 'welcome')?.idempotencyKey).toBe(
			'welcome:c1',
		)
	})

	it('gives no welcome bonus for an event that earns nothing', async () => {
		await program({ welcomePoints: 50, minimumSpendMinor: 10_000 })
		sale('small', { amountMinor: 100 })
		await earn('small')
		expect(await ledger()).toHaveLength(0)
	})

	it('lets an operator enroll a customer, once', async () => {
		const off = await call('POST', '/members/c1/welcome', writer)
		expect(off.status).toBe(409)
		expect((await off.json()).error).toBe('welcome_off')
		await program({ welcomePoints: 40 })
		const first = await call('POST', '/members/c1/welcome', writer)
		expect(first.status).toBe(201)
		expect(await first.json()).toMatchObject({ balance: 40, replayed: false })
		const again = await call('POST', '/members/c1/welcome', writer)
		expect(again.status).toBe(200)
		expect(await again.json()).toMatchObject({ balance: 40, replayed: true })
		// A later event does not pay the bonus again.
		sale('o1')
		expect(await (await earn('o1')).json()).toMatchObject({
			welcomePoints: 0,
			balance: 65,
		})
		expect((await call('POST', '/members/nobody/welcome', writer)).status).toBe(
			404,
		)
		expect((await call('POST', '/members/bad id/welcome', writer)).status).toBe(
			400,
		)
		await program({ status: 'paused', welcomePoints: 40 })
		const paused = await call('POST', '/members/c2/welcome', writer)
		expect((await paused.json()).error).toBe('program_inactive')
	})

	it('shows earn and welcome rows in the member history', async () => {
		await program({ welcomePoints: 10 })
		sale('o1')
		await earn('o1')
		const detail = await (await call('GET', '/members/c1', reader)).json()
		expect(
			detail.member.history.map(
				(h: { type: string; source: string | null }) => [h.type, h.source],
			),
		).toEqual(
			expect.arrayContaining([
				['earn', 'shop_order'],
				['welcome', null],
			]),
		)
	})

	it('keeps organizations apart', async () => {
		sale('o1')
		// Org B has no customer c1, so the same event earns nothing there.
		const tokenB = await mint({ canUpdate: true }, ORG_B)
		await call('PUT', '/program', tokenB, PROGRAM)
		const res = await earn('o1', 'shop_order', tokenB)
		expect(await res.json()).toEqual({
			outcome: 'skipped',
			reason: 'no_customer',
		})
		expect(await ledger()).toHaveLength(0)
	})

	it('is gone with the person when they are erased', async () => {
		await program({ welcomePoints: 10 })
		sale('o1')
		await earn('o1')
		const db = await getTenantDb(ORG_A)
		expect(await db.select().from(loyaltyLedger)).toHaveLength(2)
		await erasePerson(db, { customerId: 'c1' }, { actorId: 'user-1' })
		expect(await db.select().from(loyaltyLedger)).toHaveLength(0)
		expect(await db.select().from(loyaltyAccounts)).toHaveLength(0)
	})

	it('reports the welcome bonus again when the first answer is replayed', async () => {
		await program({ welcomePoints: 50 })
		sale('o1')
		await earn('o1')
		const again = await (await earn('o1')).json()
		expect(again).toMatchObject({ replayed: true, welcomePoints: 50 })
		sale('o2')
		await earn('o2')
		expect(await (await earn('o2')).json()).toMatchObject({ welcomePoints: 0 })
	})

	it('falls back to UTC for a stored zone the runtime does not know', async () => {
		await program({ earnMethod: 'visit', currency: null })
		await (
			await getTenantDb(ORG_A)
		)
			.update(loyaltyProgram)
			.set({ timeZone: 'Mars/Base' })
		sale('v1')
		const res = await earn('v1')
		expect(res.status).toBe(201)
		expect((await ledger())[0]?.earnDay).toBe('2026-06-01')
	})

	it('skips an event with a non-finite time', async () => {
		sale('bad', { occurredAt: Number.NaN })
		expect(await (await earn('bad')).json()).toEqual({
			outcome: 'skipped',
			reason: 'invalid_event',
		})
	})

	it('refuses to register a source type twice unless told to replace it', () => {
		const other = { type: 'shop_order', read: async () => null }
		expect(() => registerLoyaltyEarnSource(other)).toThrow(/already registered/)
		registerLoyaltyEarnSource(other, { replace: true })
	})

	it('does not report a welcome for an earn that did not pay one, even in the same millisecond', async () => {
		await program({ welcomePoints: 50 })
		sale('o1')
		sale('o2')
		const db = await getTenantDb(ORG_A)
		const first = await earnFromSource(db, {
			source: 'shop_order',
			sourceRef: 'o1',
			now: 5,
		})
		const second = await earnFromSource(db, {
			source: 'shop_order',
			sourceRef: 'o2',
			now: 5,
		})
		expect(first.ok && first.value).toMatchObject({ welcomePoints: 50 })
		expect(second.ok && second.value).toMatchObject({ welcomePoints: 0 })
		const again = await earnFromSource(db, {
			source: 'shop_order',
			sourceRef: 'o2',
			now: 9,
		})
		expect(again.ok && again.value).toMatchObject({
			replayed: true,
			welcomePoints: 0,
		})
	})

	it('skips, without throwing, an event whose amount is not a safe integer', async () => {
		for (const [ref, amountMinor] of [
			['frac', 12.5],
			['nan', Number.NaN],
			['neg', -5],
			['huge', Number.MAX_SAFE_INTEGER],
		] as const) {
			sale(ref, { amountMinor })
			const res = await earn(ref)
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({
				outcome: 'skipped',
				reason: 'invalid_event',
			})
		}
		expect(await ledger()).toHaveLength(0)
	})
})
