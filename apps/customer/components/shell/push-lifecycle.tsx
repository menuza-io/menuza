import * as Linking from 'expo-linking'
import { useRouter } from 'expo-router'
import { useEffect } from 'react'
import { AppState } from 'react-native'
import { useAppSnapshot } from '../../lib/app/use-app'
import {
	notificationsAdapter,
	type PushTapData,
} from '../../lib/push/notifications'
import { destinationForPush } from '../../lib/push/tap'
import { usePushManager } from '../../lib/push/use-push'

/**
 * The signed-in customer's push, wired once: it registers this phone again
 * when the system already allows notifications (a token can change), and it
 * opens the right place when a push is tapped, from a cold start or while the
 * app runs. Renders nothing.
 */
export function PushLifecycle() {
	const router = useRouter()
	const manager = usePushManager()
	const { configuration } = useAppSnapshot()
	const site = configuration.siteAddress

	useEffect(() => {
		if (!manager) return
		void manager.sync()
		// Allowed from the phone's settings while the app was in the background.
		const subscription = AppState.addEventListener('change', (status) => {
			if (status === 'active') void manager.sync()
		})
		return () => subscription.remove()
	}, [manager])

	useEffect(() => {
		if (!manager) return
		const adapter = notificationsAdapter()
		const open = (data: PushTapData | null) => {
			if (!data) return
			// Handled: a re-run of this effect must not read it as the launch tap.
			adapter.clearInitialTap()
			const destination = destinationForPush(data, site)
			if (destination.kind === 'screen') {
				router.push(destination.pathname as never)
			} else if (destination.kind === 'web') {
				void Linking.openURL(destination.url).catch(() => {})
			}
		}
		let active = true
		void adapter
			.initialTap()
			.then((data) => {
				// A replaced effect leaves the tap for its successor to read.
				if (!data || !active) return
				// `open` also clears the tap: the system keeps returning the last one
				// until told to stop, so it would replay on every later launch.
				open(data)
			})
			.catch(() => {})
		const unsubscribe = adapter.onTap(open)
		return () => {
			active = false
			unsubscribe()
		}
	}, [manager, router, site])

	return null
}
