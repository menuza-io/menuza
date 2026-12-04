import { i18n } from '@lingui/core'
import Constants from 'expo-constants'
import * as Notifications from 'expo-notifications'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'
import { APP_VERSION } from '../../constants'
import { jwtAuthApi } from '../api'

/**
 * The operator phone's push registration. After sign-in the app asks for
 * permission, gets an Expo push token and registers it with the App
 * (`POST /api/push/devices`); signing out removes it (`DELETE`). The member can
 * switch push off in Settings, which also removes the registration.
 */

const TOKEN_KEY = 'push_registered_token'
const DEVICE_KEY = 'push_registered_device'
const ENABLED_KEY = 'push_enabled'

export type PushRegistrationResult =
	'registered' | 'denied' | 'unavailable' | 'failed'

export async function isPushEnabled(): Promise<boolean> {
	return (await SecureStore.getItemAsync(ENABLED_KEY)) !== '0'
}

/** Back to the default (on) so the next member on this phone starts fresh. */
export async function resetPushPreference(): Promise<void> {
	await SecureStore.deleteItemAsync(ENABLED_KEY)
}

export async function setPushPreference(enabled: boolean): Promise<void> {
	await SecureStore.setItemAsync(ENABLED_KEY, enabled ? '1' : '0')
}

function platform(): 'ios' | 'android' | null {
	return Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : null
}

function projectId(): string | undefined {
	const extra = Constants.expoConfig?.extra as
		{ eas?: { projectId?: string } } | undefined
	return extra?.eas?.projectId ?? Constants.easConfig?.projectId
}

/**
 * Bumped by every removal. A registration that started before it finished
 * after an opt-out or sign-out, so it takes its own device back down.
 */
let epoch = 0

function logFailure(step: string, error: unknown) {
	// The error class only, never the token.
	console.warn(
		`[push] ${step} failed:`,
		error instanceof Error ? error.name : typeof error,
	)
}

/** Removes the stored registration. True when there is nothing left on the server. */
async function removeStored(): Promise<boolean> {
	const deviceId = await SecureStore.getItemAsync(DEVICE_KEY)
	if (!deviceId) {
		await SecureStore.deleteItemAsync(TOKEN_KEY)
		return true
	}
	const response = await jwtAuthApi.removePushDevice(deviceId)
	// Keep the id on failure so the next removal can retry.
	if (!response.success) return false
	// A removal that finishes late must not wipe a newer session's registration.
	if ((await SecureStore.getItemAsync(DEVICE_KEY)) === deviceId) {
		await SecureStore.deleteItemAsync(DEVICE_KEY)
		await SecureStore.deleteItemAsync(TOKEN_KEY)
	}
	return true
}

/**
 * Asks for permission (once, when it has not been decided), gets the token and
 * registers it. Never throws: a phone that cannot get a token (a simulator, no
 * Google services) just stays unregistered.
 */
export async function registerForPush(): Promise<PushRegistrationResult> {
	const os = platform()
	if (!os) return 'unavailable'
	const startedAt = epoch
	try {
		if (os === 'android') {
			await Notifications.setNotificationChannelAsync('default', {
				name: 'default',
				importance: Notifications.AndroidImportance.DEFAULT,
			})
		}
		let permission = await Notifications.getPermissionsAsync()
		if (!permission.granted && permission.canAskAgain) {
			permission = await Notifications.requestPermissionsAsync()
		}
		if (!permission.granted) return 'denied'

		const { data: token } = await Notifications.getExpoPushTokenAsync({
			projectId: projectId(),
		})
		// Expo rotated the token: drop the old registration first.
		const previous = await SecureStore.getItemAsync(TOKEN_KEY)
		// If the old one cannot be removed, stop: overwriting the stored id would
		// lose the only handle to it. The next launch retries.
		if (previous && previous !== token && !(await removeStored())) {
			return 'failed'
		}

		const response = await jwtAuthApi.registerPushDevice({
			token,
			platform: os,
			locale: i18n.locale || 'en',
			appVersion: APP_VERSION,
		})
		const deviceId = response.success ? response.data?.deviceId : undefined
		if (!deviceId) return 'failed'
		if (startedAt !== epoch) {
			// Opted out or signed out while this was in flight.
			const removed = await jwtAuthApi.removePushDevice(deviceId)
			// Keep the handle for a retry, but never over a newer registration's.
			if (!removed.success && !(await SecureStore.getItemAsync(DEVICE_KEY))) {
				await SecureStore.setItemAsync(TOKEN_KEY, token)
				await SecureStore.setItemAsync(DEVICE_KEY, deviceId)
			}
			return 'unavailable'
		}
		await SecureStore.setItemAsync(TOKEN_KEY, token)
		await SecureStore.setItemAsync(DEVICE_KEY, deviceId)
		return 'registered'
	} catch (error) {
		logFailure('registration', error)
		return 'unavailable'
	}
}

/**
 * Removes this phone's registration. Call it while still signed in. Returns
 * false when the server could not be reached; the stored id is kept for retry.
 */
export async function unregisterPush(): Promise<boolean> {
	epoch += 1
	try {
		// No waiting for an in-flight registration: it sees the bumped epoch and
		// takes its own device down, so this removal only handles what is stored.
		return await removeStored()
	} catch (error) {
		logFailure('removal', error)
		return false
	}
}
