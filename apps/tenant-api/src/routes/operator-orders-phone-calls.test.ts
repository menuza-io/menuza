import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { brand } from '@repo/config/brand'
import {
	destroyTenantDb,
	getTenantDb,
	orderCallAttempts,
	provisionTenantDb,
} from '@repo/tenant-db'
import { Hono } from 'hono'
import { SignJWT } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findActiveOrganizationById } from '../lib/origin.ts'
import { insertOrder } from '../services/loyalty-test-fixture.ts'
import { operatorOrderRoutes } from './operator-orders.ts'

/**
 * The operator's view of the calls made about an order (#258): its history and
 * the Needs attention count. Ids, statuses and times only.
 */

vi.mock('../lib/origin.ts', () => ({
	findActiveOrganizationById: vi.fn(),
	lookupActiveOrganization: vi.fn(async () => ({ status: 'missing' })),
	resolveOrganizationForBrowserAuth: vi.fn(),
	resolvePublishedOrganization: vi.fn(async () => null),
}))

const ORG = 'org_order_phone_calls'
const OPERATOR_TOKEN = 'test-operator-token-very-long-and-secure-12345'
const NOW = Date.UTC(2026, 10, 21, 18, 0, 0)

describe('phone calls on an order (#258)', () => {
	let directory: string
	let app: Hono

	const jwt = (locationIds?: string[] | null) =>
		new SignJWT({
			orgId: ORG,
			role: 'operator',
			scope: 'orders:read',
			...(locationIds === undefined ? {} : { locationIds }),
		})
			.setProtectedHeader({ alg: 'HS256' })
			.setAudience('tenant-api-operator')
			.setIssuer(brand.shortName)
			.setSubject('operator-1')
			.setExpirationTime('1h')
			.sign(new TextEncoder().encode(OPERATOR_TOKEN))

	const get = async (route: string, token?: string) =>
		app.request(`/operator/orders${route}`, {
			headers: { authorization: `Bearer ${token ?? (await jwt())}` },
		})

	async function attempt(
		orderId: string,
		over: Partial<typeof orderCallAttempts.$inferInsert> = {},
	) {
		const db = await getTenantDb(ORG)
		await db.insert(orderCallAttempts).values({
			orderId,
			locationId: 'loc-1',
			attempt: 1,
			callRef: `ref-${Math.random().toString(36).slice(2, 12)}`,
			status: 'unanswered',
			createdAt: NOW - 600_000,
			updatedAt: NOW - 540_000,
			endedAt: NOW - 540_000,
			...over,
		})
	}

	beforeEach(async () => {
		directory = fs.mkdtempSync(path.join(os.tmpdir(), 'order-phone-calls-'))
		vi.stubEnv('TENANT_DB_DIR', directory)
		vi.stubEnv('DATA_REGION', 'us')
		vi.stubEnv('TENANT_OPERATOR_TOKEN', OPERATOR_TOKEN)
		vi.mocked(findActiveOrganizationById).mockResolvedValue({
			id: ORG,
			slug: 'acme',
			customDomain: null,
			hasProvisionedDb: true,
			dataRegion: 'us',
		} as never)
		await provisionTenantDb(ORG)
		app = new Hono()
		app.route('/operator/orders', operatorOrderRoutes)
	})

	afterEach(async () => {
		try {
			await destroyTenantDb(ORG)
		} finally {
			fs.rmSync(directory, { recursive: true, force: true })
			vi.unstubAllEnvs()
			vi.clearAllMocks()
		}
	})

	it('lists the calls on the order, in order, with when the key was pressed', async () => {
		const id = await insertOrder(ORG, {
			status: 'accepted',
			paymentMethod: 'handoff',
			paymentStatus: 'unpaid',
			locationId: 'loc-1',
		})
		await attempt(id, { attempt: 1, status: 'unanswered' })
		await attempt(id, {
			attempt: 2,
			status: 'confirmed',
			createdAt: NOW - 300_000,
			endedAt: NOW - 240_000,
			confirmedAt: NOW - 250_000,
		})
		// A call held back for opening hours is not part of the history.
		const other = await insertOrder(ORG, {
			status: 'accepted',
			paymentMethod: 'handoff',
			paymentStatus: 'unpaid',
			locationId: 'loc-1',
		})
		await attempt(other, {
			status: 'deferred',
			endedAt: null,
			nextAttemptAt: NOW,
		})

		const res = await get(`/${id}`)
		expect(res.status).toBe(200)
		const body = (await res.json()) as {
			phoneCalls: Array<Record<string, unknown>>
		}
		expect(body.phoneCalls).toEqual([
			{
				attempt: 1,
				status: 'unanswered',
				at: NOW - 600_000,
				endedAt: NOW - 540_000,
				confirmedAt: null,
			},
			{
				attempt: 2,
				status: 'confirmed',
				at: NOW - 300_000,
				endedAt: NOW - 240_000,
				confirmedAt: NOW - 250_000,
			},
		])
		const none = (await (await get(`/${other}`)).json()) as {
			phoneCalls: unknown[]
		}
		expect(none.phoneCalls).toEqual([])
		// Nothing but ids, statuses and times: no call reference, no number.
		expect(JSON.stringify(body.phoneCalls)).not.toMatch(/ref-|\+1|callRef/)
	})

	it('counts orders still New after both calls went unanswered, per location, for the feed', async () => {
		const flagged = await insertOrder(ORG, {
			status: 'accepted',
			paymentMethod: 'handoff',
			paymentStatus: 'unpaid',
			locationId: 'loc-1',
		})
		await attempt(flagged, { attempt: 1 })
		await attempt(flagged, { attempt: 2, status: 'failed' })
		const oneCall = await insertOrder(ORG, {
			status: 'accepted',
			paymentMethod: 'handoff',
			paymentStatus: 'unpaid',
			locationId: 'loc-1',
		})
		await attempt(oneCall, { attempt: 1 })
		const accepted = await insertOrder(ORG, {
			status: 'preparing',
			paymentMethod: 'handoff',
			paymentStatus: 'unpaid',
			locationId: 'loc-1',
		})
		await attempt(accepted, { attempt: 1 })
		await attempt(accepted, { attempt: 2 })
		const confirmed = await insertOrder(ORG, {
			status: 'accepted',
			paymentMethod: 'handoff',
			paymentStatus: 'unpaid',
			locationId: 'loc-2',
		})
		await attempt(confirmed, {
			attempt: 1,
			status: 'confirmed',
			confirmedAt: NOW - 590_000,
		})
		await attempt(confirmed, { attempt: 2 })

		const body = (await (await get('/attention')).json()) as {
			unansweredCalls: Array<{ locationId: string; count: number }>
		}
		expect(body.unansweredCalls).toEqual([{ locationId: 'loc-1', count: 1 }])
		// A viewer limited to another location sees none of it.
		const limited = (await (
			await get('/attention', await jwt(['loc-2']))
		).json()) as {
			unansweredCalls: unknown[]
		}
		expect(limited.unansweredCalls).toEqual([])
		const nobody = (await (await get('/attention', await jwt([]))).json()) as {
			unansweredCalls: unknown[]
		}
		expect(nobody.unansweredCalls).toEqual([])
	})

	it('needs the orders read token', async () => {
		expect((await app.request('/operator/orders/attention')).status).toBe(401)
	})
})
