import { waitFor } from '@testing-library/react-native'
import * as Linking from 'expo-linking'
import { PushLifecycle } from './push-lifecycle'
import {
	type NotificationsAdapter,
	type PushTapData,
	setNotificationsAdapter,
} from '@/lib/push/notifications'
import {
	makeApp,
	ORGANIZATION,
	PROFILE,
	renderWithStore,
	SIGNED_IN,
} from '@/test/app-harness'
import { makeConfiguration } from '@/test/support'

const mockPush = jest.fn()
jest.mock('expo-router', () => ({
	useRouter: () => ({ push: mockPush }),
}))

const clearInitialTap = jest.fn()

function adapter(initial: PushTapData | null) {
	const listeners: Array<(data: PushTapData) => void> = []
	const value: NotificationsAdapter = {
		permission: async () => 'granted',
		requestPermission: async () => 'granted',
		token: async () => 'ExponentPushToken[abcdefgh12345678]',
		onTap: (listener) => {
			listeners.push(listener)
			return () => {}
		},
		initialTap: async () => initial,
		clearInitialTap,
		showWhileOpen: () => {},
	}
	return {
		value,
		tap: (data: PushTapData) => listeners.forEach((l) => l(data)),
	}
}

async function mount() {
	const app = makeApp(
		{
			'/resources/sites': { json: ORGANIZATION },
			'/auth/me': { json: PROFILE },
			'/push/preferences': { json: { available: true, marketing: false } },
			'/push/devices': { status: 201, json: { id: 'dev_1' } },
		},
		{
			tokens: SIGNED_IN,
			configuration: makeConfiguration({
				origin: 'https://acme.epic-startup.com',
			}),
		},
	)
	await app.store.start()
	await waitFor(() =>
		expect(app.store.getSnapshot().profileStatus).toBe('loaded'),
	)
	renderWithStore(app.store, <PushLifecycle />)
	return app
}

describe('PushLifecycle', () => {
	afterEach(() => {
		setNotificationsAdapter(null)
		mockPush.mockClear()
		clearInitialTap.mockClear()
		jest.mocked(Linking.openURL).mockClear()
	})

	it('registers this phone again on launch when notifications are allowed', async () => {
		setNotificationsAdapter(adapter(null).value)
		const app = await mount()
		await waitFor(() => expect(app.transport.paths).toContain('/push/devices'))
	})

	it('opens the profile screen for a push that started the app', async () => {
		setNotificationsAdapter(
			adapter({ url: '/profile', messageId: 'cold_1', kind: 'service' }).value,
		)
		await mount()
		await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/profile'))
	})

	it('forgets the launch tap so a later launch does not replay it', async () => {
		setNotificationsAdapter(
			adapter({ url: '/profile', messageId: 'cold_2', kind: 'service' }).value,
		)
		await mount()
		await waitFor(() => expect(clearInitialTap).toHaveBeenCalledTimes(1))
	})

	it('opens a site page in the browser and opens a tapped site page', async () => {
		const fake = adapter(null)
		setNotificationsAdapter(fake.value)
		await mount()
		const data = { url: '/shop', messageId: 'live_1', kind: 'marketing' }
		fake.tap(data)
		await waitFor(() =>
			expect(Linking.openURL).toHaveBeenCalledWith(
				'https://acme.epic-startup.com/shop',
			),
		)
	})
})
