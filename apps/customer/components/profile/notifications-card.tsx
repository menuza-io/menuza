import { useLingui } from '@lingui/react/macro'
import { View } from 'react-native'
import { type usePushSettings } from '../../lib/push/use-push'
import { Button, Card, Checkbox, Text } from '../ui'

/**
 * Notification settings. Hidden while loading and whenever push is not offered
 * (switched off for this site's region, or an older server), so there is never
 * a dead switch. Service messages follow the system permission; offers have
 * their own switch and are off until the customer turns them on.
 */
export function NotificationsCard({
	push,
}: {
	push: ReturnType<typeof usePushSettings>
}) {
	const { t } = useLingui()
	const { state, busy, denied, enable, setMarketing, retry } = push
	if (state.kind === 'loading' || state.kind === 'unavailable') return null

	if (state.kind === 'failed') {
		return (
			<Card className="gap-3">
				<Text variant="label" accessibilityRole="header">
					{t`Notifications`}
				</Text>
				<Text variant="muted" accessibilityLiveRegion="polite">
					{t`We couldn't load your notification settings.`}
				</Text>
				<Button variant="outline" onPress={() => void retry()}>
					{t`Try again`}
				</Button>
			</Card>
		)
	}

	const granted = state.permission === 'granted'
	return (
		<Card className="gap-3">
			<View className="gap-1.5">
				<Text variant="label" accessibilityRole="header">
					{t`Notifications`}
				</Text>
				<Text variant="muted">
					{t`Get updates from this business on this phone.`}
				</Text>
			</View>
			{granted || state.preferences.marketing ? (
				// Shown whenever the server still holds an opt-in, even after the
				// system permission was taken away, so it can always be turned off.
				<Checkbox
					label={t`Send me offers and news`}
					checked={state.preferences.marketing}
					disabled={busy}
					onChange={(checked) => void setMarketing(checked)}
				/>
			) : null}
			{granted ? null : state.permission === 'denied' || denied ? (
				<Text variant="muted" accessibilityLiveRegion="polite">
					{t`Notifications are off for this app. Turn them on in your phone's settings.`}
				</Text>
			) : (
				<Button loading={busy} onPress={() => void enable()}>
					{t`Turn on notifications`}
				</Button>
			)}
		</Card>
	)
}
