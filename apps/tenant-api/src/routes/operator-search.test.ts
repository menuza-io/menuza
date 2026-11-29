import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { brand } from '@repo/config/brand'
import {
	customers,
	destroyTenantDb,
	getTenantDb,
	provisionTenantDb,
	restaurantOrders,
} from '@repo/tenant-db'
import { Hono } from 'hono'
import * as jose from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type PublishedOrganization } from '../lib/origin.ts'
import { operatorSearchRoutes } from './operator-search.ts'

const SECRET = 'test-operator-secret-key-for-search-routes-32chars!!'
const ORG = 'org_search_a'
const ORG_B = 'org_search_b'

const orgs = vi.hoisted(() => new Map<string, PublishedOrganization>())
vi.mock('../lib/origin.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../lib/origin.ts')>()),
	findActiveOrganizationById: vi.fn(async (id: string) => orgs.get(id) ?? null),
}))

let tempDir: string
const app = new Hono()
app.route('/operator/search', operatorSearchRoutes)

type Claims = Record<string, unknown>
const BOTH: Claims = { scope: 'search', searchOrders: true, searchGuests: true }

async function token(claims: Claims = BOTH, orgId = ORG) {
	const now = Math.floor(Date.now() / 1000)
	return new jose.SignJWT({ role: 'operator', orgId, ...claims })
		.setProtectedHeader({ alg: 'HS256' })
		.setSubject('usr_1')
		.setIssuer(brand.shortName)
		.setAudience('tenant-api-operator')
		.setIssuedAt(now)
		.setExpirationTime(now + 300)
		.sign(new TextEncoder().encode(SECRET))
}

async function search(query: string, jwt: string | null) {
	return app.request(`/operator/search?${query}`, {
		headers: jwt ? { Authorization: `Bearer ${jwt}` } : {},
	})
}

type Body = {
	results: {
		orders?: {
			total: number
			items: Array<{
				id: string
				number: string
				dishes: string[]
				moreDishes: number
				locationId: string
			}>
		}
		guests?: {
			total: number
			items: Array<{ key: string; name: string; phone: string | null }>
		}
	}
}

function order(
	id: string,
	extra: Partial<typeof restaurantOrders.$inferInsert> = {},
) {
	return {
		id,
		orgId: ORG,
		number: `N-${id}`,
		status: 'completed',
		paymentMethod: 'handoff',
		paymentStatus: 'unpaid',
		fulfillment: 'pickup',
		locationId: 'loc_a',
		locationName: 'Olaya',
		contactName: 'Someone',
		contactPhone: '+15550000000',
		currency: 'USD',
		subtotalCents: 1000,
		taxCents: 0,
		totalCents: 1000,
		lines: [{ itemName: 'Plain rice', quantity: 1 }],
		idempotencyKey: `idem_${id}`,
		requestHash: 'h',
		receiptTokenHash: `r_${id}`,
		createdAt: new Date(),
		...extra,
	} as typeof restaurantOrders.$inferInsert
}

beforeEach(async () => {
	tempDir = mkdtempSync(path.join(tmpdir(), 'op-search-'))
	process.env.TENANT_DB_DIR = tempDir
	process.env.DATA_REGION = 'us'
	process.env.TENANT_OPERATOR_TOKEN = SECRET
	for (const id of [ORG, ORG_B]) {
		orgs.set(id, {
			id,
			slug: id,
			customDomain: null,
			hasProvisionedDb: true,
			dataRegion: 'us',
		} as PublishedOrganization)
		await provisionTenantDb(id)
	}
	const db = await getTenantDb(ORG)
	await db.insert(customers).values([
		{
			id: 'cus_v',
			name: 'Vera Signed',
			phone: '+14155550101',
			phoneVerified: true,
			email: 'vera@example.com',
		},
		{ id: 'cus_o', name: 'Otto Olaya', phone: '+14155550202', phoneVerified: true },
	])
	await db.insert(restaurantOrders).values([
		order('1', {
			customerId: 'cus_v',
			contactName: 'Vera Signed',
			contactPhone: '+14155550101',
			locationId: 'loc_a',
			lines: [
				{ itemName: 'Chicken burrito', quantity: 1 },
				{ itemName: 'Quesadilla', quantity: 2 },
				{ itemName: 'Nachos', quantity: 1 },
				{ itemName: 'Horchata', quantity: 1 },
			],
		}),
		order('2', {
			customerId: 'cus_o',
			contactName: 'Otto Olaya',
			contactPhone: '+14155550202',
			locationId: 'loc_b',
			lines: [{ itemName: 'Chicken burrito', quantity: 1 }],
		}),
	])
	// Another organization's data must never appear.
	const other = await getTenantDb(ORG_B)
	await other.insert(customers).values({
		id: 'cus_x',
		name: 'Vera Elsewhere',
		phone: '+14155550101',
	})
})

afterEach(async () => {
	for (const id of [ORG, ORG_B]) await destroyTenantDb(id)
	rmSync(tempDir, { recursive: true, force: true })
})

describe('GET /operator/search (#225)', () => {
	it('finds a guest by phone and their recent orders, with the dishes on the row', async () => {
		const res = await search('q=5550101', await token())
		expect(res.status).toBe(200)
		const body = (await res.json()) as Body
		expect(body.results.guests?.items.map((g) => g.key)).toEqual(['c_cus_v'])
		expect(body.results.guests?.items[0]?.phone).toBe('+14155550101')
		expect(body.results.orders?.items.map((o) => o.id)).toEqual(['1'])
		expect(body.results.orders?.items[0]).toMatchObject({
			dishes: ['Chicken burrito', 'Quesadilla'],
			moreDishes: 2,
		})
	})

	it('finds orders by dish and by number, at most five with the full count', async () => {
		const db = await getTenantDb(ORG)
		await db.insert(restaurantOrders).values(
			Array.from({ length: 6 }, (_, index) =>
				order(`bulk${index}`, { lines: [{ itemName: 'Falafel wrap' }] }),
			),
		)
		const body = (await (await search('q=falafel&types=orders', await token())).json()) as Body
		expect(body.results.orders?.items).toHaveLength(5)
		expect(body.results.orders?.total).toBe(6)
		expect(body.results.guests).toBeUndefined()
		const byNumber = (await (await search('q=N-2&types=orders', await token())).json()) as Body
		expect(byNumber.results.orders?.items.map((o) => o.id)).toEqual(['2'])
	})

	it('answers no guest group to a member without the customer grant (not searched, not shown)', async () => {
		const jwt = await token({ scope: 'search', searchOrders: true })
		const body = (await (await search('q=vera&types=orders,guests', jwt)).json()) as Body
		expect(body.results.guests).toBeUndefined()
		expect(body.results.orders?.items.map((o) => o.id)).toEqual(['1'])
	})

	it('answers no order group without the orders grant', async () => {
		const jwt = await token({ scope: 'search', searchGuests: true })
		const body = (await (await search('q=vera', jwt)).json()) as Body
		expect(body.results.orders).toBeUndefined()
		expect(body.results.guests?.items).toHaveLength(1)
	})

	it('limits a location-scoped member to their locations, orders and guests', async () => {
		const scoped = await token({ ...BOTH, locationIds: ['loc_b'] })
		const body = (await (await search('q=chicken', scoped)).json()) as Body
		expect(body.results.orders?.items.map((o) => o.locationId)).toEqual(['loc_b'])
		const guests = (await (await search('q=vera', scoped)).json()) as Body
		// Vera only ordered at loc_a: outside this member's scope.
		expect(guests.results.guests?.items).toEqual([])
		const otto = (await (await search('q=otto', scoped)).json()) as Body
		expect(otto.results.guests?.items.map((g) => g.key)).toEqual(['c_cus_o'])
	})

	it('the location parameter narrows but never widens the scope', async () => {
		const scoped = await token({ ...BOTH, locationIds: ['loc_b'] })
		const outside = (await (await search('q=vera&locationId=loc_a', scoped)).json()) as Body
		expect(outside.results.orders?.items).toEqual([])
		expect(outside.results.guests?.items).toEqual([])
		const all = await token()
		const narrowed = (await (await search('q=chicken&locationId=loc_a', all)).json()) as Body
		expect(narrowed.results.orders?.items.map((o) => o.id)).toEqual(['1'])
	})

	it('refuses a forged, wrong-scope, grantless-claim or missing token', async () => {
		expect((await search('q=vera', null)).status).toBe(401)
		const forged = await new jose.SignJWT({ role: 'operator', orgId: ORG, scope: 'search', searchGuests: true })
			.setProtectedHeader({ alg: 'HS256' })
			.setAudience('tenant-api-operator')
			.setIssuer(brand.shortName)
			.setExpirationTime('5m')
			.sign(new TextEncoder().encode('not-the-operator-secret-not-the-operator-secret'))
		expect((await search('q=vera', forged)).status).toBe(401)
		// A people token (or any other scope) is not a search token.
		const people = await token({ scope: 'people', peopleCustomers: true })
		expect((await search('q=vera', people)).status).toBe(401)
		const none = await token({ scope: 'search' })
		const body = (await (await search('q=vera', none)).json()) as Body
		expect(body.results).toEqual({})
	})

	it('never reaches another organization', async () => {
		const jwt = await token(BOTH, ORG_B)
		const body = (await (await search('q=vera', jwt)).json()) as Body
		expect(body.results.guests?.items.map((g) => g.name)).toEqual(['Vera Elsewhere'])
		expect(body.results.orders?.items).toEqual([])
	})

	it('refuses a query under two characters', async () => {
		expect((await search('q=v', await token())).status).toBe(400)
		expect((await search('q=', await token())).status).toBe(400)
	})
})
