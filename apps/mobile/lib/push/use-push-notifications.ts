import * as Notifications from 'expo-notifications'
import { router, useRootNavigationState, type Href } from 'expo-router'
import { useEffect } from 'react'
import { isPushEnabled, registerForPush } from './push-service'
import { pushTargetPath } from './push-target'

Notifications.setNotificationHandler({
	handleNotification: async () => ({
		shouldShowBanner: true,
		shouldShowList: true,
		shouldPlaySound: false,
		shouldSetBadge: false,
	}),
})

export function openNotification(
	response: Notifications.NotificationResponse | null,
) {
	if (!response) return
	const path = pushTargetPath(response.notification.request.content.data)
	if (path) router.push(path as Href)
}

/**
 * Registers the phone for push once the member is signed in (unless they
 * switched it off in Settings) and opens the route a tapped notification
 * carries, including the tap that launched the app.
 */
export function usePushNotifications(isAuthenticated: boolean) {
	const navigationReady = Boolean(useRootNavigationState()?.key)

	useEffect(() => {
		if (!isAuthenticated) return
		let cancelled = false
		void (async () => {
			if (!(await isPushEnabled()) || cancelled) return
			await registerForPush()
		})()
		return () => {
			cancelled = true
		}
	}, [isAuthenticated])

	useEffect(() => {
		if (!isAuthenticated || !navigationReady) return
		let disposed = false
		const subscription = Notifications.addNotificationResponseReceivedListener(
			(response) => {
				openNotification(response)
				// Else the launch lookup replays this tap after the next sign-in.
				Notifications.clearLastNotificationResponse()
			},
		)
		void Notifications.getLastNotificationResponseAsync().then((response) => {
			if (!response || disposed) return
			openNotification(response)
			Notifications.clearLastNotificationResponse()
		})
		return () => {
			disposed = true
			subscription.remove()
		}
	}, [isAuthenticated, navigationReady])
}
