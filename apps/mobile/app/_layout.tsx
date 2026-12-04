import './global.css'

import * as Linking from 'expo-linking'
import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import React, { useEffect } from 'react'
import { AppUpdatePrompt } from '../components/app-update-prompt'
import { AuthGuard } from '../components/auth-guard'
import { AuthProvider } from '../lib/auth/auth-context'
import { useAuth } from '../lib/auth/hooks/use-auth'
import { I18nProvider } from '../lib/i18n'
import { handleDeepLink } from '../lib/navigation'
import { usePushNotifications } from '../lib/push/use-push-notifications'

function PushNotifications() {
	const { isAuthenticated } = useAuth()
	usePushNotifications(isAuthenticated)
	return null
}

export default function RootLayout() {
	useEffect(() => {
		// Configure deep linking for authentication redirects
		Linking.createURL('/')

		// Handle initial URL if app was opened via deep link
		const handleInitialURL = async () => {
			const initialUrl = await Linking.getInitialURL()
			if (initialUrl) {
				// Handle the deep link after a short delay to ensure navigation is ready
				setTimeout(() => {
					void handleDeepLink(initialUrl)
				}, 500)
			}
		}

		void handleInitialURL()

		// Listen for incoming links while app is running
		const subscription = Linking.addEventListener('url', (event) => {
			void handleDeepLink(event.url)
		})

		return () => {
			subscription?.remove()
		}
	}, [])

	return (
		<I18nProvider>
			<AuthProvider>
				<StatusBar style="auto" />
				<Stack screenOptions={{ headerShown: false }}>
					{/* Root index screen for initial routing */}
					<Stack.Screen
						name="index"
						options={{
							headerShown: false,
							// Prevent going back to index screen
							gestureEnabled: false,
						}}
					/>

					{/* Authentication group - unauthenticated users */}
					<Stack.Screen
						name="(auth)"
						options={{
							headerShown: false,
							// Allow navigation within auth group
							gestureEnabled: true,
						}}
					/>

					{/* Dashboard group - authenticated users */}
					<Stack.Screen
						name="(dashboard)"
						options={{
							headerShown: false,
							// Prevent going back to auth screens when authenticated
							gestureEnabled: false,
						}}
					/>

					{/* OAuth callback screen - special handling */}
					<Stack.Screen
						name="auth/callback"
						options={{
							headerShown: false,
							// Prevent manual navigation to callback
							gestureEnabled: false,
							// Hide from navigation history
							presentation: 'transparentModal',
						}}
					/>
				</Stack>

				{/* Auth guard handles protected route logic */}
				<AuthGuard />
				<PushNotifications />

				{/* Update banner, or a blocking screen below the minimum version */}
				<AppUpdatePrompt />
			</AuthProvider>
		</I18nProvider>
	)
}
