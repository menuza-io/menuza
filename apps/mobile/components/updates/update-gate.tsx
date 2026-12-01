import { Trans, useLingui } from '@lingui/react/macro'
import React, { type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useAppUpdate } from '../../lib/updates/app-update'
import { Button, Screen } from '../ui'

/**
 * Update prompts around the whole app (#299): a banner above it for "Update
 * available", and, below the minimum version, a blocking screen over it. The
 * app stays mounted underneath so its navigation state survives. Rendered
 * under the language provider so both read in the person's language.
 */
export function UpdateGate({ children }: { children: ReactNode }) {
	const update = useAppUpdate()
	return (
		<View className="flex-1">
			{update.state.kind === 'available' ? (
				<UpdateBanner
					message={update.state.message}
					canOpenStore={update.storeUrl !== null}
					onUpdate={update.openStore}
					onDismiss={update.dismiss}
				/>
			) : null}
			<View className="flex-1">{children}</View>
			{/* Over the app, which stays mounted so its navigation state is not lost. */}
			{update.state.kind === 'required' ? (
				<View className="absolute inset-0" testID="update-gate-overlay">
					<UpdateRequiredScreen
						message={update.state.message}
						canOpenStore={update.storeUrl !== null}
						onUpdate={update.openStore}
					/>
				</View>
			) : null}
		</View>
	)
}

export function UpdateBanner({
	message,
	canOpenStore,
	onUpdate,
	onDismiss,
}: {
	message: string | null
	canOpenStore: boolean
	onUpdate: () => void
	onDismiss: () => void
}) {
	const { t } = useLingui()
	return (
		<View
			className="bg-primary flex-row items-center gap-3 px-4 py-3"
			accessibilityLiveRegion="polite"
			testID="update-banner"
		>
			<Text className="text-primary-foreground flex-1 text-sm font-medium">
				{message ?? t`A new version is available.`}
			</Text>
			{canOpenStore ? (
				<Pressable
					onPress={onUpdate}
					accessibilityRole="button"
					testID="update-banner-update"
				>
					<Text className="text-primary-foreground text-sm font-semibold underline">
						<Trans>Update</Trans>
					</Text>
				</Pressable>
			) : null}
			<Pressable
				onPress={onDismiss}
				accessibilityRole="button"
				accessibilityLabel={t`Dismiss`}
				testID="update-banner-dismiss"
			>
				<Text className="text-primary-foreground text-lg">×</Text>
			</Pressable>
		</View>
	)
}

export function UpdateRequiredScreen({
	message,
	canOpenStore,
	onUpdate,
}: {
	message: string | null
	canOpenStore: boolean
	onUpdate: () => void
}) {
	const { t } = useLingui()
	return (
		<Screen className="bg-background">
			<View
				className="flex-1 items-center justify-center gap-4 px-6"
				testID="update-required"
			>
				<Text className="text-foreground text-center text-3xl font-bold">
					<Trans>Please update the app</Trans>
				</Text>
				<Text className="text-muted-foreground text-center text-base leading-6">
					{message ??
						t`This version is no longer supported. Update to keep using the app.`}
				</Text>
				{canOpenStore ? (
					<Button onPress={onUpdate} className="w-full" testID="update-now">
						<Trans>Update</Trans>
					</Button>
				) : (
					<Text className="text-muted-foreground text-center text-sm">
						<Trans>Open the App Store or Google Play and update the app.</Trans>
					</Text>
				)}
			</View>
		</Screen>
	)
}
