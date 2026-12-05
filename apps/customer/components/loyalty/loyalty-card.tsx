import { useLingui } from '@lingui/react/macro'
import { View } from 'react-native'
import { useAppSnapshot } from '../../lib/app/use-app'
import { useLoyaltyWallet } from '../../lib/loyalty/use-loyalty'
import { Card, Text } from '../ui'

/**
 * The customer's points: balance, tier, expiry and rewards on hold. Hidden
 * while loading and whenever loyalty is not offered, so there is never an
 * empty card.
 */
export function LoyaltyCard() {
	const { t } = useLingui()
	const state = useLoyaltyWallet()
	const { language } = useAppSnapshot()
	if (state.kind !== 'ready') return null
	const { wallet } = state
	const unit = wallet.program.unitLabel === 'stars' ? t`stars` : t`points`
	const held = wallet.redemptions.filter((item) => item.state === 'held')
	const expiry = wallet.expiry
	const tierName = wallet.tier?.current?.name
	const next = wallet.tier?.next
	const pointsToGo = next?.pointsToGo ?? 0
	const nextName = next?.name ?? ''
	// The count and the date describe the same batch: the next one to expire.
	const expiringPoints = expiry?.nextExpiryPoints ?? 0
	const expiresSoon = (expiry?.expiringWithin30d ?? 0) > 0
	const expiryDate = expiry?.nextExpiryAt
		? new Date(expiry.nextExpiryAt).toLocaleDateString(language.code)
		: ''
	return (
		<Card className="gap-3" testID="loyalty-card">
			<Text variant="label" accessibilityRole="header">
				{t`Rewards`}
			</Text>
			<View className="gap-1">
				<Text variant="heading">{`${wallet.balance} ${unit}`}</Text>
				{tierName ? <Text variant="muted">{t`Tier: ${tierName}`}</Text> : null}
				{next ? (
					<Text variant="muted">
						{t`${pointsToGo} more to reach ${nextName}`}
					</Text>
				) : null}
			</View>
			{expiresSoon && expiringPoints > 0 && expiryDate ? (
				<Text variant="muted" accessibilityLiveRegion="polite">
					{t`${expiringPoints} ${unit} expire on ${expiryDate}`}
				</Text>
			) : null}
			{held.length > 0 ? (
				<View className="gap-1">
					<Text variant="label">{t`On hold`}</Text>
					{held.map((item) => (
						<Text key={item.id} variant="muted">
							{`${item.rewardName} (${item.points})`}
						</Text>
					))}
				</View>
			) : null}
		</Card>
	)
}
