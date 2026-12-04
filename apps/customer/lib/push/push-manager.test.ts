import { TenantApiClient } from '../api/tenant-api-client'
import { type AuthTokens } from '../session/auth-tokens'
import { CustomerSession } from '../session/customer-session'
import { createMemoryTokenStorage } from '../session/token-storage'
import { memoryDeviceStore } from './device-store'
import {
	type NotificationPermission,
	type NotificationsAdapter,
} from './notifications'
import { PushManager } from './push-manager'
import { header, type StubReply, StubTransport } from '@/test/stub-transport'
import { makeAccessToken, makeConfiguration } from '@/test/support'

const TOKEN = 'ExponentPushToken[abcdefgh12345678]'

type Routes = Record<string, StubReply | ((body: unknown) => StubReply)>

function fakeAdapter(
	options: {
		permission?: NotificationPermission
		afterRequest?: NotificationPermission
		token?: string | null
	} = {},
) {
	let permission = options.permission ?? 'undetermined'
	return {
		permission: jest.fn(async () => permission),
		requestPermission: jest.fn(async () => {
			permission = options.afterRequest ?? 'granted'
			return permission
		}),
		token: jest.fn(async () =>
			options.token === undefined ? TOKEN : options.token,
		),
		onTap: jest.fn(() => () => {}),
		initialTap: jest.fn(async () => null),
		clearInitialTap: jest.fn(),
		showWhileOpen: jest.fn(),
	} satisfies NotificationsAdapter
}

async function setup(routes: Routes = {}, adapter = fakeAdapter()) {
	const transport = new StubTransport((request) => {
		const path = new URL(request.url).pathname
		const route = routes[`${request.method} ${path}`] ?? routes[path]
		if (!route) return { status: 404, raw: '{"error":"Not Found"}' }
		return typeof route === 'function'
			? route(request.body ? JSON.parse(request.body) : undefined)
			: route
	})
	const tokens: AuthTokens = {
		accessToken: makeAccessToken(),
		refreshToken: 'refresh-1',
	}
	const session = new CustomerSession(
		new TenantApiClient(makeConfiguration(), transport.send),
		createMemoryTokenStorage(tokens),
	)
	await session.restore()
	const devices = memoryDeviceStore()
	const manager = new PushManager({
		session,
		language: () => 'ar',
		devices,
		adapter: () => adapter,
		platform: 'android',
	})
	return { manager, transport, devices, adapter }
}

describe('PushManager', () => {
	it('is unavailable when the node does not offer push', async () => {
		const { manager } = await setup({
			'/push/preferences': { json: { available: false } },
		})
		expect(await manager.state()).toEqual({ kind: 'unavailable' })
	})

	it('is unavailable on an older node without the route', async () => {
		const { manager } = await setup({})
		expect(await manager.state()).toEqual({ kind: 'unavailable' })
	})

	it('reports the permission and the switches, calling the regional node directly', async () => {
		const { manager, transport } = await setup(
			{ '/push/preferences': { json: { available: true, marketing: false } } },
			fakeAdapter({ permission: 'denied' }),
		)
		expect(await manager.state()).toEqual({
			kind: 'ready',
			permission: 'denied',
			preferences: { marketing: false },
		})
		const request = transport.lastRequest
		expect(request?.url.origin).toBe('https://tenant-us.epic-startup.com')
		expect(header(request, 'Authorization')).toMatch(/^Bearer /)
	})

	it('asks the system, registers the token and remembers the device id', async () => {
		const { manager, transport, devices, adapter } = await setup({
			'POST /push/devices': { status: 201, json: { id: 'dev_1' } },
			'/push/preferences': { json: { available: true, marketing: false } },
		})
		expect(await manager.enable()).toEqual({
			kind: 'enabled',
			preferences: { marketing: false },
		})
		expect(adapter.requestPermission).toHaveBeenCalledTimes(1)
		expect(adapter.showWhileOpen).toHaveBeenCalled()
		const post = transport.recorded.find(
			(entry) => entry.request.method === 'POST',
		)
		expect(post?.body).toEqual({
			token: TOKEN,
			platform: 'android',
			locale: 'ar',
		})
		expect(devices.values.get('org_1')).toBe('dev_1')
	})

	it('does not register when the customer says no', async () => {
		const { manager, transport } = await setup(
			{},
			fakeAdapter({ afterRequest: 'denied' }),
		)
		expect(await manager.enable()).toEqual({ kind: 'denied' })
		expect(transport.recorded).toHaveLength(0)
	})

	it('reports no_token when the phone cannot get one', async () => {
		const { manager, transport } = await setup(
			{},
			fakeAdapter({ permission: 'granted', token: null }),
		)
		expect(await manager.enable()).toEqual({ kind: 'no_token' })
		expect(transport.recorded).toHaveLength(0)
	})

	it('sends only the marketing flag when the switch changes', async () => {
		const { manager, transport } = await setup({
			'PUT /push/preferences': (body) => ({
				json: { available: true, ...(body as object) },
			}),
		})
		expect(await manager.setPreferences({ marketing: true })).toEqual({
			marketing: true,
		})
		expect(transport.lastRequest?.body).toEqual({ marketing: true })
	})

	it('sync registers again only when allowed and offered, and never throws', async () => {
		const granted = await setup(
			{
				'/push/preferences': { json: { available: true, marketing: false } },
				'POST /push/devices': { status: 201, json: { id: 'dev_2' } },
			},
			fakeAdapter({ permission: 'granted' }),
		)
		await granted.manager.sync()
		expect(granted.devices.values.get('org_1')).toBe('dev_2')

		const undetermined = await setup({}, fakeAdapter())
		await undetermined.manager.sync()
		expect(undetermined.transport.recorded).toHaveLength(0)

		const off = await setup(
			{ '/push/preferences': { json: { available: false } } },
			fakeAdapter({ permission: 'granted' }),
		)
		await off.manager.sync()
		expect(off.transport.paths).toEqual(['/push/preferences'])

		const broken = await setup(
			{ '/push/preferences': { status: 500, raw: '{}' } },
			fakeAdapter({ permission: 'granted' }),
		)
		await expect(broken.manager.sync()).resolves.toBeUndefined()
	})

	it('unregister deletes the device and forgets its id, even offline', async () => {
		const ok = await setup({
			'DELETE /push/devices/dev_1': { status: 204, raw: '' },
		})
		await ok.devices.write('org_1', 'dev_1')
		await ok.manager.unregister()
		expect(ok.transport.recorded[0]?.request.method).toBe('DELETE')
		expect(ok.devices.values.has('org_1')).toBe(false)

		const failing = await setup({
			'DELETE /push/devices/dev_9': { status: 500, raw: '{}' },
		})
		await failing.devices.write('org_1', 'dev_9')
		await failing.manager.unregister()
		expect(failing.devices.values.has('org_1')).toBe(false)

		const none = await setup()
		await none.manager.unregister()
		expect(none.transport.recorded).toHaveLength(0)
	})

	it('a registration that started before sign-out does not register afterwards', async () => {
		let release: () => void = () => {}
		const gate = new Promise<void>((resolve) => (release = resolve))
		const adapter = fakeAdapter({ permission: 'granted' })
		adapter.token.mockImplementation(async () => {
			await gate
			return TOKEN
		})
		const { manager, transport, devices } = await setup(
			{
				'/push/preferences': { json: { available: true, marketing: false } },
				'POST /push/devices': { status: 201, json: { id: 'dev_7' } },
				'DELETE /push/devices/dev_7': { status: 204, raw: '' },
			},
			adapter,
		)
		const syncing = manager.sync()
		await new Promise((resolve) => setTimeout(resolve, 5))
		const signingOut = manager.unregister()
		release()
		await Promise.all([syncing, signingOut])
		// The registration that started before sign-out gives up before it posts.
		expect(transport.paths).not.toContain('/push/devices')
		expect(devices.values.has('org_1')).toBe(false)
	})

	it('a sync that starts while sign-out is deleting the device does not register', async () => {
		let release: () => void = () => {}
		const gate = new Promise<void>((resolve) => (release = resolve))
		const { manager, transport, devices } = await setup(
			{
				'/push/preferences': { json: { available: true, marketing: false } },
				'POST /push/devices': { status: 201, json: { id: 'dev_8' } },
				'DELETE /push/devices/dev_1': () => ({ status: 204, raw: '' }),
			},
			fakeAdapter({ permission: 'granted' }),
		)
		await devices.write('org_1', 'dev_1')
		const original = devices.read.bind(devices)
		devices.read = async (orgId) => {
			await gate
			return original(orgId)
		}
		const signingOut = manager.unregister()
		await manager.sync()
		release()
		await signingOut
		expect(transport.paths).not.toContain('/push/devices')
		expect(devices.values.has('org_1')).toBe(false)
	})
})
