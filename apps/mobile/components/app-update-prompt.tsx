import { Trans, useLingui } from '@lingui/react/macro'
import React from 'react'
import { Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useAppUpdate } from '../lib/updates/app-update'
import { Button } from './ui/button'
import { ErrorBanner } from './ui/error-banner'

/**
 * Update prompts for the operator app. Renders a blocking screen over the app
 * when the build is below the minimum version, a dismissable banner when it is
 * below the recommended version, and nothing otherwise (including when the
 * policy could not be fetched).
 */
export function AppUpdatePrompt() {
	const { t } = useLingui()
	const update = useAppUpdate()
	const { state } = update

	if (state.kind === 'none') return null

	if (state.kind === 'required') {
		return (
			<SafeAreaView
				className="bg-background absolute inset-0 z-50 items-center justify-center px-8"
				accessibilityViewIsModal
			>
				<View className="items-center gap-4">
					<Text className="text-foreground text-center text-2xl font-bold">
						<Trans>Update required</Trans>
					</Text>
					<Text className="text-muted-foreground text-center text-base">
						{state.message ?? (
							<Trans>
								This version is no longer supported. Update the app to keep
								using it.
							</Trans>
						)}
					</Text>
					{update.storeUrl ? (
						<Button onPress={update.openStore}>
							<Trans>Update</Trans>
						</Button>
					) : null}
				</View>
			</SafeAreaView>
		)
	}

	return (
		<SafeAreaView
			className="absolute inset-x-0 top-0 z-40"
			pointerEvents="box-none"
		>
			<ErrorBanner
				type="info"
				message={state.message ?? t`A new version of the app is available.`}
				dismissible
				onDismiss={update.dismiss}
				actionText={update.storeUrl ? t`Update` : undefined}
				onAction={update.storeUrl ? update.openStore : undefined}
			/>
		</SafeAreaView>
	)
}
