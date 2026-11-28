import { UNSTARTED_CALL_FLAG } from '@repo/common/order-calls'
import {
	ConfigFlag,
	db,
	eq,
	inArray,
	OrderAttentionCall,
	Organization,
	OrganizationLocation,
} from '@repo/database'
import { RouterContextProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	createAuthenticatedRequest,
	createTestOrganization,
	createTestSession,
	createTestUser,
} from '#tests/test-utils.ts'
import { action, loader } from './locations_.$locationId.unstarted-call.ts'

const flagIds: string[] = []

async function setup(
	options: {
		role?: 'admin' | 'viewer'
		flag?: boolean
		region?: 'us' | 'ksa'
		phone?: string | null
	} = {},
) {
	const user = await createTestUser()
	const organization = await createTestOrganization(
		user.id,
		options.role ?? 'admin',
	)
	await db
		.update(Organization)
		.set({ dataRegion: options.region ?? 'us' })
		.where(eq(Organization.id, organization.id))
	const { cookie } = await createTestSession(user.id)
	const [location] = await db
		.insert(OrganizationLocation)
		.values({
			organizationId: organization.id,
			name: 'Main',
			slug: `main-${crypto.randomUUID().slice(0, 8)}`,
			phone: options.phone === undefined ? '(415) 555-0100' : options.phone,
			timezone: 'America/New_York',
			isActive: true,
			isDefault: true,
		})
		.returning()
	if (options.flag !== false) {
		const [row] = await db
			.insert(ConfigFlag)
			.values({
				key: UNSTARTED_CALL_FLAG,
				value: true,
				level: 'organization',
				organizationId: organization.id,
			})
			.returning({ id: ConfigFlag.id })
		flagIds.push(row!.id)
	}
	const url = `http://localhost:3001/${organization.slug}/settings/locations/${location!.id}/unstarted-call`
	const args = (init?: RequestInit) => ({
		request: createAuthenticatedRequest(url, init ?? {}, cookie),
		params: { orgSlug: organization.slug, locationId: location!.id },
		context: new RouterContextProvider(),
		url: new URL(url),
		pattern: '/:orgSlug/settings/locations/:locationId/unstarted-call',
	})
	const post = (fields: Record<string, string>) =>
		action(args({ method: 'POST', body: new URLSearchParams(fields) }) as never)
	const read = async () => {
		const res = await loader(args() as never)
		return (await res.json()) as Record<string, unknown>
	}
	const stored = async () => {
		const [row] = await db
			.select({ value: OrganizationLocation.unstartedOrderCall })
			.from(OrganizationLocation)
			.where(eq(OrganizationLocation.id, location!.id))
		return row?.value ?? null
	}
	return { organization, location: location!, post, read, stored, args }
}

describe('Settings > Locations > call us if an order is not started (#258)', () => {
	let fetchSpy: ReturnType<typeof vi.spyOn>
	let regionCalls: Array<{ url: string; body: Record<string, unknown> }>

	beforeEach(() => {
		delete process.env.ORDER_UNSTARTED_CALL_ENABLED
		regionCalls = []
		fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async (input, init) => {
				regionCalls.push({
					url: String(input),
					body: JSON.parse(String(init?.body)) as Record<string, unknown>,
				})
				return Response.json({ ok: true })
			})
	})
	afterEach(async () => {
		fetchSpy.mockRestore()
		delete process.env.ORDER_UNSTARTED_CALL_ENABLED
		if (flagIds.length) {
			await db
				.delete(ConfigFlag)
				.where(inArray(ConfigFlag.id, flagIds.splice(0)))
		}
	})

	it('shows the setting off by default, with the location phone as the number', async () => {
		const { read } = await setup()
		expect(await read()).toMatchObject({
			available: true,
			canEdit: true,
			enabled: false,
			phone: null,
			defaultPhone: '+14155550100',
			waitMinutes: 5,
		})
	})

	it('is not offered with the flag off, the kill switch on or in the KSA', async () => {
		const noFlag = await setup({ flag: false })
		expect(await noFlag.read()).toEqual({ available: false })
		expect(
			(
				await noFlag.post({
					intent: 'save',
					enabled: 'true',
					phone: '',
					waitMinutes: '5',
				})
			).status,
		).toBe(404)
		expect(await noFlag.stored()).toBeNull()

		const ksa = await setup({ region: 'ksa' })
		expect(await ksa.read()).toEqual({ available: false })

		const killed = await setup()
		process.env.ORDER_UNSTARTED_CALL_ENABLED = 'false'
		expect(await killed.read()).toEqual({ available: false })
	})

	it('saves the switch, an own number and the wait', async () => {
		const { post, read, stored } = await setup()
		const res = await post({
			intent: 'save',
			enabled: 'true',
			phone: '650-555-0123',
			waitMinutes: '8',
		})
		expect(res.status).toBe(200)
		expect(JSON.parse((await stored())!)).toEqual({
			enabled: true,
			phone: '+16505550123',
			waitMinutes: 8,
		})
		expect(await read()).toMatchObject({
			enabled: true,
			phone: '+16505550123',
			waitMinutes: 8,
		})
	})

	it('refuses a bad number, a wait out of range, and switching on with no number at all', async () => {
		const { post, stored } = await setup()
		const save = (fields: Record<string, string>) =>
			post({
				intent: 'save',
				enabled: 'true',
				phone: '',
				waitMinutes: '5',
				...fields,
			})
		expect(await (await save({ phone: '12345' })).json()).toMatchObject({
			error: 'invalid_phone',
		})
		expect((await save({ waitMinutes: '0' })).status).toBe(400)
		expect((await save({ waitMinutes: '999' })).status).toBe(400)
		expect(await stored()).toBeNull()

		const bare = await setup({ phone: null })
		expect(
			await (
				await bare.post({
					intent: 'save',
					enabled: 'true',
					phone: '',
					waitMinutes: '5',
				})
			).json(),
		).toMatchObject({ error: 'no_number' })
	})

	it('refuses a member without the settings permissions', async () => {
		const { post, read, stored } = await setup({ role: 'viewer' })
		await expect(
			post({ intent: 'save', enabled: 'true', phone: '', waitMinutes: '5' }),
		).rejects.toMatchObject({ status: 403 })
		expect(await stored()).toBeNull()
		await expect(read()).rejects.toMatchObject({ status: 403 })
	})

	it('"Call me now" asks the region to ring the number with a sample order and logs a test call', async () => {
		const { post, organization, location } = await setup()
		const res = await post({ intent: 'call_me_now', phone: '' })
		expect(await res.json()).toEqual({ ok: true, called: true })
		expect(regionCalls).toHaveLength(1)
		expect(regionCalls[0]!.url).toMatch(/\/api\/order-calls\/test$/)
		expect(regionCalls[0]!.body).toMatchObject({
			orgId: organization.id,
			locationId: location.id,
			phone: '+14155550100',
		})
		// Only the number and ids cross: no order, no guest.
		expect(Object.keys(regionCalls[0]!.body).sort()).toEqual(
			['callRef', 'language', 'locationId', 'orgId', 'phone'].sort(),
		)
		const logged = await db
			.select()
			.from(OrderAttentionCall)
			.where(eq(OrderAttentionCall.locationId, location.id))
		expect(logged).toHaveLength(1)
		expect(logged[0]).toMatchObject({ test: true, orderId: null })
	})

	it('limits "Call me now" to three an hour and reports a region that fails', async () => {
		const { post } = await setup()
		for (let index = 0; index < 3; index++) {
			expect((await post({ intent: 'call_me_now', phone: '' })).status).toBe(
				200,
			)
		}
		expect((await post({ intent: 'call_me_now', phone: '' })).status).toBe(429)

		const down = await setup()
		fetchSpy.mockImplementation(async () => new Response('no', { status: 500 }))
		const res = await down.post({ intent: 'call_me_now', phone: '' })
		expect(res.status).toBe(502)
	})
})
