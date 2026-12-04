import {
	createUpdateController,
	fallbackStoreUrl,
	fetchAppVersionPolicy,
} from '@repo/common/app-update'
import Constants from 'expo-constants'
import { useEffect, useSyncExternalStore } from 'react'
import { AppState, Linking, Platform } from 'react-native'
import { buildConfiguration } from '../app/create-app-store'

/**
 * The customer app's update prompts: ask the App's public `app-version` route
 * at start and on resume; a dismissable banner below the recommended version,
 * a blocking screen below the minimum, and nothing at all when the policy
 * cannot be reached. A white-label build passes its own tenant slug so the
 * Update button opens its store listing.
 */

/** `ios`, `android`, or null where there is no store to update from (web). */
export function storePlatform(): 'ios' | 'android' | null {
	return Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : null
}

export function createAppUpdate(config: {
	version: string | null | undefined
	platform: 'ios' | 'android' | null
	baseUrl: string
	/** A white-label build's tenant slug; empty for the un-branded app. */
	slug?: string | null
	androidPackage?: string | null
}) {
	const { platform } = config
	const controller = createUpdateController({
		currentVersion: platform ? config.version : null,
		fetchPolicy: async () =>
			platform
				? fetchAppVersionPolicy({
						baseUrl: config.baseUrl,
						app: 'customer',
						platform,
						slug: config.slug,
					})
				: null,
		fallbackStoreUrl: platform
			? fallbackStoreUrl({ platform, androidPackage: config.androidPackage })
			: null,
	})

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

/** The app's own controller, built on first use (the build constants are native). */
let instance: ReturnType<typeof createAppUpdate> | null = null

export function appUpdateInstance() {
	if (!instance) {
		const configuration = buildConfiguration()
		instance = createAppUpdate({
			version: Constants.expoConfig?.version,
			platform: storePlatform(),
			baseUrl: configuration.appBaseUrl,
			slug: configuration.siteAddress.slug,
			androidPackage: Constants.expoConfig?.android?.package,
		})
	}
	return instance
}

export function useAppUpdate() {
	return appUpdateInstance().useAppUpdate()
}
