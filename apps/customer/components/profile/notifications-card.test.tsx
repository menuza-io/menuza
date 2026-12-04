import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import { ProfileScreen } from './profile-screen'
import { i18n } from '@/lib/i18n/lingui'
import {
	type NotificationsAdapter,
	setNotificationsAdapter,
} from '@/lib/push/notifications'
import {
	makeApp,
	ORGANIZATION,
	PROFILE,
	renderWithStore,
	SIGNED_IN,
} from '@/test/app-harness'

function adapter(permission: 'granted' | 'undetermined' | 'denied') {
	let current = permission
	const value: NotificationsAdapter = {
		permission: async () => current,
		requestPermission: async () => {
			current = 'granted'
			return current
		},
		token: async () => 'ExponentPushToken[abcdefgh12345678]',
		onTap: () => () => {},
		initialTap: async () => null,
		clearInitialTap: () => {},
		showWhileOpen: () => {},
	}
	return value
}

async function profileWith(routes: Parameters<typeof makeApp>[0]) {
	const app = makeApp(
		{
			'/resources/sites': { json: ORGANIZATION },
			'/auth/me': { json: PROFILE },
			...routes,
		},
		{ tokens: SIGNED_IN },
	)
	await app.store.start()
	await waitFor(() =>
		expect(app.store.getSnapshot().profileStatus).toBe('loaded'),
	)
	renderWithStore(app.store, <ProfileScreen />)
	return app
}

describe('NotificationsCard', () => {
	afterEach(() => {
		setNotificationsAdapter(null)
		act(() => {
			i18n.activate('en')
		})
	})

	it('is hidden when this site has no push', async () => {
		setNotificationsAdapter(adapter('undetermined'))
		await profileWith({ '/push/preferences': { json: { available: false } } })
		await screen.findByText('Your profile')
		expect(screen.queryByText('Notifications')).toBeNull()
	})

	it('offers to turn notifications on and shows the offers switch afterwards', async () => {
		setNotificationsAdapter(adapter('undetermined'))
		const app = await profileWith({
			'/push/preferences': { json: { available: true, marketing: false } },
			'/push/devices': { status: 201, json: { id: 'dev_1' } },
		})
		fireEvent.press(await screen.findByText('Turn on notifications'))
		expect(await screen.findByText('Send me offers and news')).toBeTruthy()
		expect(app.transport.paths).toContain('/push/devices')
	})

	it('toggles marketing with its own switch', async () => {
		setNotificationsAdapter(adapter('granted'))
		const app = await profileWith({
			'/push/preferences': (request) =>
				request.method === 'PUT'
					? { json: { available: true, marketing: true } }
					: { json: { available: true, marketing: false } },
		})
		fireEvent.press(await screen.findByLabelText('Send me offers and news'))
		await waitFor(() =>
			expect(screen.getByLabelText('Send me offers and news')).toBeChecked(),
		)
		const put = app.transport.recorded.find(
			(entry) => entry.request.method === 'PUT',
		)
		expect(put?.body).toEqual({ marketing: true })
	})

	it('points to the phone settings when the system said no', async () => {
		setNotificationsAdapter(adapter('denied'))
		await profileWith({
			'/push/preferences': { json: { available: true, marketing: false } },
		})
		expect(
			await screen.findByText(/Turn them on in your phone's settings/),
		).toBeTruthy()
	})

	it('still lets a customer turn offers off after the system permission was taken away', async () => {
		setNotificationsAdapter(adapter('denied'))
		await profileWith({
			'/push/preferences': { json: { available: true, marketing: true } },
		})
		expect(await screen.findByLabelText('Send me offers and news')).toBeTruthy()
		expect(
			screen.getByText(/Turn them on in your phone's settings/),
		).toBeTruthy()
	})
})
