import { renderHook, waitFor } from '@testing-library/react-native'
import * as Notifications from 'expo-notifications'
import { router } from 'expo-router'
import { registerForPush, isPushEnabled } from '../push-service'
import {
	openNotification,
	usePushNotifications,
} from '../use-push-notifications'

jest.mock('expo-notifications', () => ({
	setNotificationHandler: jest.fn(),
	addNotificationResponseReceivedListener: jest.fn(() => ({
		remove: jest.fn(),
	})),
	getLastNotificationResponseAsync: jest.fn(async () => null),
	clearLastNotificationResponse: jest.fn(),
}))

jest.mock('expo-router', () => ({
	router: { push: jest.fn() },
	useRootNavigationState: jest.fn(() => ({ key: 'root' })),
}))

jest.mock('../push-service', () => ({
	isPushEnabled: jest.fn(),
	registerForPush: jest.fn(),
}))

const n = Notifications as jest.Mocked<typeof Notifications>
const response = (data: unknown) =>
	({ notification: { request: { content: { data } } } }) as never

beforeEach(() => {
	jest.clearAllMocks()
	;(isPushEnabled as jest.Mock).mockResolvedValue(true)
	n.getLastNotificationResponseAsync.mockResolvedValue(null)
})

describe('usePushNotifications', () => {
	it('registers once signed in', async () => {
		renderHook(() => usePushNotifications(true))
		await waitFor(() => expect(registerForPush).toHaveBeenCalledTimes(1))
	})

	it('does nothing while signed out', () => {
		renderHook(() => usePushNotifications(false))
		expect(registerForPush).not.toHaveBeenCalled()
		expect(n.addNotificationResponseReceivedListener).not.toHaveBeenCalled()
	})

	it('respects the Settings toggle', async () => {
		;(isPushEnabled as jest.Mock).mockResolvedValue(false)
		renderHook(() => usePushNotifications(true))
		await waitFor(() => expect(isPushEnabled).toHaveBeenCalled())
		expect(registerForPush).not.toHaveBeenCalled()
	})

	it('opens the tap that launched the app', async () => {
		n.getLastNotificationResponseAsync.mockResolvedValue(
			response({ kind: 'k', url: '/settings', notificationId: 'n1' }),
		)
		renderHook(() => usePushNotifications(true))
		await waitFor(() => expect(router.push).toHaveBeenCalledWith('/settings'))
		expect(n.clearLastNotificationResponse).toHaveBeenCalled()
	})
})

describe('openNotification', () => {
	it('routes a tap to the payload url and ignores unsafe ones', () => {
		openNotification(response({ url: '/organizations' }))
		expect(router.push).toHaveBeenCalledWith('/organizations')
		openNotification(response({ url: 'https://evil.test' }))
		openNotification(null)
		expect(router.push).toHaveBeenCalledTimes(1)
	})
})
