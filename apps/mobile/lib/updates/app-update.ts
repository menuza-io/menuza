import {
	createUpdateController,
	fallbackStoreUrl,
	fetchAppVersionPolicy,
} from '@repo/common/app-update'
import Constants from 'expo-constants'
import { useEffect, useSyncExternalStore } from 'react'
import { AppState, Linking, Platform } from 'react-native'

/**
 * The operator app's update prompts (#299). At start and whenever the app comes
 * back to the foreground it asks the App's public `app-version` route which
 * versions are recommended and required for this platform. Below the
 * recommended version: a dismissable banner. Below the minimum: a screen that
 * blocks use until the store update is installed. If the policy cannot be
 * reached nothing happens; the app carries on.
 */

const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || 'http://localhost:3001'

/** `ios`, `android`, or null where there is no store to update from (web). */
export function storePlatform(): 'ios' | 'android' | null {
	return Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : null
}

/** One update controller and the hook that wires its checks to start and resume. */
export function createAppUpdate(config: {
	version: string | null | undefined
	platform: 'ios' | 'android' | null
	baseUrl: string
	androidPackage?: string | null
}) {
	const { platform } = config
	const controller = createUpdateController({
		currentVersion: platform ? config.version : null,
		fetchPolicy: async () =>
			platform
				? fetchAppVersionPolicy({
						baseUrl: config.baseUrl,
						app: 'operator',
						platform,
					})
				: null,
		fallbackStoreUrl: platform
			? fallbackStoreUrl({ platform, androidPackage: config.androidPackage })
			: null,
	})

	/** The update snapshot, with the checks wired to start and resume. Mount once. */
	function useAppUpdate() {
		const snapshot = useSyncExternalStore(
			controller.subscribe,
			controller.getSnapshot,
			controller.getSnapshot,
		)
		useEffect(() => {
			void controller.check('start')
			const subscription = AppState.addEventListener('change', (next) => {
				if (next === 'active') void controller.check('resume')
			})
			return () => subscription.remove()
		}, [])
		return {
			...snapshot,
			dismiss: controller.dismiss,
			openStore: () => {
				if (snapshot.storeUrl) void Linking.openURL(snapshot.storeUrl)
			},
		}
	}

	return { controller, useAppUpdate }
}

export const { controller: appUpdate, useAppUpdate } = createAppUpdate({
	version: Constants.expoConfig?.version,
	platform: storePlatform(),
	baseUrl: API_BASE_URL,
	androidPackage: Constants.expoConfig?.android?.package,
})
