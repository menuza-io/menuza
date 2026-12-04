import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { jwtAuthApi } from '../../api'
import {
	isPushEnabled,
	registerForPush,
	resetPushPreference,
	setPushPreference,
	unregisterPush,
} from '../push-service'
import { pushTargetPath } from '../push-target'

jest.mock('expo-notifications', () => ({
	AndroidImportance: { DEFAULT: 3 },
	setNotificationChannelAsync: jest.fn(),
	getPermissionsAsync: jest.fn(),
	requestPermissionsAsync: jest.fn(),
	getExpoPushTokenAsync: jest.fn(),
	setNotificationHandler: jest.fn(),
	addNotificationResponseReceivedListener: jest.fn(),
	getLastNotificationResponseAsync: jest.fn(),
	clearLastNotificationResponse: jest.fn(),
}))

jest.mock('expo-constants', () => ({
	__esModule: true,
	default: { expoConfig: { extra: { eas: { projectId: 'proj-1' } } } },
}))

jest.mock('../../api', () => ({
	jwtAuthApi: {
		registerPushDevice: jest.fn(),
		removePushDevice: jest.fn(),
	},
}))

jest.mock('@lingui/core', () => ({ i18n: { locale: 'ar' } }))

const n = Notifications as jest.Mocked<typeof Notifications>
const api = jwtAuthApi as unknown as {
	registerPushDevice: jest.Mock
	removePushDevice: jest.Mock
}
const store = SecureStore as jest.Mocked<typeof SecureStore>
const TOKEN = 'ExponentPushToken[abcdefghijkl]'

beforeEach(() => {
	jest.clearAllMocks()
	n.getPermissionsAsync.mockResolvedValue({
		granted: true,
		canAskAgain: true,
	} as never)
	n.getExpoPushTokenAsync.mockResolvedValue({ data: TOKEN } as never)
	api.registerPushDevice.mockResolvedValue({
		success: true,
		data: { deviceId: 'd1' },
	})
})

describe('registerForPush', () => {
	it('posts the token with platform and locale', async () => {
		await expect(registerForPush()).resolves.toBe('registered')
		expect(n.getExpoPushTokenAsync).toHaveBeenCalledWith({
			projectId: 'proj-1',
		})
		expect(api.registerPushDevice).toHaveBeenCalledWith(
			expect.objectContaining({ token: TOKEN, locale: 'ar' }),
		)
		expect(store.setItemAsync).toHaveBeenCalledWith(
			'push_registered_token',
			TOKEN,
		)
		expect(store.setItemAsync).toHaveBeenCalledWith(
			'push_registered_device',
			'd1',
		)
	})

	it('prompts when permission is undecided and stops when refused', async () => {
		n.getPermissionsAsync.mockResolvedValue({
			granted: false,
			canAskAgain: true,
		} as never)
		n.requestPermissionsAsync.mockResolvedValue({
			granted: false,
			canAskAgain: false,
		} as never)
		await expect(registerForPush()).resolves.toBe('denied')
		expect(n.requestPermissionsAsync).toHaveBeenCalled()
		expect(api.registerPushDevice).not.toHaveBeenCalled()
	})

	it('does not prompt again when the user already refused', async () => {
		n.getPermissionsAsync.mockResolvedValue({
			granted: false,
			canAskAgain: false,
		} as never)
		await expect(registerForPush()).resolves.toBe('denied')
		expect(n.requestPermissionsAsync).not.toHaveBeenCalled()
	})

	it('reports a server refusal and never throws on token errors', async () => {
		api.registerPushDevice.mockResolvedValue({ success: false })
		await expect(registerForPush()).resolves.toBe('failed')
		n.getExpoPushTokenAsync.mockRejectedValue(new Error('no simulator'))
		await expect(registerForPush()).resolves.toBe('unavailable')
	})
})

describe('registration races and rotation', () => {
	it('takes a registration back down when removal ran meanwhile', async () => {
		api.removePushDevice.mockResolvedValue({ success: true })
		let release: (value: unknown) => void = () => {}
		api.registerPushDevice.mockReturnValue(
			new Promise((resolve) => {
				release = resolve
			}),
		)
		const pending = registerForPush()
		store.getItemAsync.mockResolvedValue(null)
		await new Promise((resolve) => setImmediate(resolve))
		await unregisterPush()
		release({ success: true, data: { deviceId: 'late' } })
		await expect(pending).resolves.toBe('unavailable')
		expect(api.removePushDevice).toHaveBeenCalledWith('late')
		expect(store.setItemAsync).not.toHaveBeenCalledWith(
			'push_registered_device',
			'late',
		)
	})

	it('removes the old registration when the token rotates', async () => {
		api.removePushDevice.mockResolvedValue({ success: true })
		store.getItemAsync.mockImplementation(async (key: string) =>
			key === 'push_registered_token'
				? 'ExponentPushToken[oldoldoldold]'
				: key === 'push_registered_device'
					? 'old-id'
					: null,
		)
		await registerForPush()
		expect(api.removePushDevice).toHaveBeenCalledWith('old-id')
	})
})

describe('removal edge cases', () => {
	it('stops rotation when the old registration cannot be removed', async () => {
		api.removePushDevice.mockResolvedValue({ success: false, status: 0 })
		store.getItemAsync.mockImplementation(async (key: string) =>
			key === 'push_registered_token'
				? 'ExponentPushToken[oldoldoldold]'
				: key === 'push_registered_device'
					? 'old-id'
					: null,
		)
		await expect(registerForPush()).resolves.toBe('failed')
		expect(api.registerPushDevice).not.toHaveBeenCalled()
		expect(store.setItemAsync).not.toHaveBeenCalled()
	})

	it('keeps a late removal from wiping a newer registration', async () => {
		let release: (value: unknown) => void = () => {}
		api.removePushDevice.mockReturnValue(
			new Promise((resolve) => {
				release = resolve
			}),
		)
		store.getItemAsync.mockResolvedValueOnce('old-id')
		const pending = unregisterPush()
		await new Promise((resolve) => setImmediate(resolve))
		store.getItemAsync.mockResolvedValue('new-id')
		release({ success: true })
		await pending
		expect(store.deleteItemAsync).not.toHaveBeenCalled()
	})
})

describe('unregisterPush', () => {
	it('deletes the registration by device id and clears local state', async () => {
		api.removePushDevice.mockResolvedValue({ success: true })
		store.getItemAsync.mockResolvedValue('d1')
		await expect(unregisterPush()).resolves.toBe(true)
		expect(api.removePushDevice).toHaveBeenCalledWith('d1')
		expect(store.deleteItemAsync).toHaveBeenCalledWith('push_registered_device')
		expect(store.deleteItemAsync).toHaveBeenCalledWith('push_registered_token')
	})

	it('does nothing without a registration', async () => {
		store.getItemAsync.mockResolvedValue(null)
		await expect(unregisterPush()).resolves.toBe(true)
		expect(api.removePushDevice).not.toHaveBeenCalled()
	})

	it('keeps the id for retry when the server call fails', async () => {
		store.getItemAsync.mockResolvedValue('d1')
		api.removePushDevice.mockResolvedValue({ success: false, status: 0 })
		await expect(unregisterPush()).resolves.toBe(false)
		expect(store.deleteItemAsync).not.toHaveBeenCalled()
	})

	it('swallows thrown errors', async () => {
		store.getItemAsync.mockResolvedValue('d1')
		api.removePushDevice.mockRejectedValue(new Error('offline'))
		await expect(unregisterPush()).resolves.toBe(false)
	})
})

describe('preference', () => {
	it('is on unless switched off, and resets to on', async () => {
		store.getItemAsync.mockResolvedValue(null)
		await expect(isPushEnabled()).resolves.toBe(true)
		await setPushPreference(false)
		expect(store.setItemAsync).toHaveBeenCalledWith('push_enabled', '0')
		store.getItemAsync.mockResolvedValue('0')
		await expect(isPushEnabled()).resolves.toBe(false)
		await resetPushPreference()
		expect(store.deleteItemAsync).toHaveBeenCalledWith('push_enabled')
	})
})

describe('pushTargetPath', () => {
	it('opens only screens this app has', () => {
		expect(pushTargetPath({ url: '/settings/security' })).toBe(
			'/settings/security',
		)
		expect(pushTargetPath({ url: '/organizations' })).toBe('/organizations')
		expect(pushTargetPath({ url: '/acme/notes/n1' })).toBeNull()
		expect(pushTargetPath({ url: '/(auth)/sign-in' })).toBeNull()
		expect(pushTargetPath({ url: '/settings/..' })).toBeNull()
		expect(pushTargetPath({ url: '/\\evil.test' })).toBeNull()
		expect(pushTargetPath({ url: 'https://evil.test' })).toBeNull()
		expect(pushTargetPath({ url: '//evil.test' })).toBeNull()
		expect(pushTargetPath({})).toBeNull()
		expect(pushTargetPath(null)).toBeNull()
	})
})
