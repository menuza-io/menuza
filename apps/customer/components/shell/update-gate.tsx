import { Trans, useLingui } from '@lingui/react/macro'
import { type ReactNode } from 'react'
import { Pressable, Text as NativeText, View } from 'react-native'
import { useAppUpdate } from '../../lib/updates/app-update'
import { Banner, Button, InsetView, Screen, Text } from '../ui'

/**
 * Update prompts around the app: a banner for "Update available" and, below
 * the minimum version, a blocking screen over the app (kept mounted underneath
 * so the customer's place is not lost). Render under the language provider.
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

function UpdateBanner({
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
		<View className="bg-primary" testID="update-banner">
			<InsetView edges={['top']} />
			<View className="flex-row items-center">
				<Banner
					className="flex-1"
					actionLabel={canOpenStore ? t`Update` : undefined}
					onAction={canOpenStore ? onUpdate : undefined}
				>
					{message ?? t`A new version of the app is available.`}
				</Banner>
				<Pressable
					onPress={onDismiss}
					accessibilityRole="button"
					accessibilityLabel={t`Dismiss`}
					className="px-4 py-3"
					testID="update-banner-dismiss"
				>
					<NativeText className="text-primary-foreground text-lg">×</NativeText>
				</Pressable>
			</View>
		</View>
	)
}

function UpdateRequiredScreen({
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
		<Screen>
			<View
				className="flex-1 items-center justify-center gap-4 px-6"
				testID="update-required"
			>
				<Text variant="title" className="text-center">
					<Trans>Please update the app</Trans>
				</Text>
				<Text variant="muted" className="text-center">
					{message ??
						t`This version is no longer supported. Update to keep using the app.`}
				</Text>
				{canOpenStore ? (
					<Button onPress={onUpdate} className="w-full" testID="update-now">
						<Trans>Update</Trans>
					</Button>
				) : (
					<Text variant="muted" className="text-center">
						<Trans>Open the App Store or Google Play and update the app.</Trans>
					</Text>
				)}
			</View>
		</Screen>
	)
}
