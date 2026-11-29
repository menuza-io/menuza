import { Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { formatMinor } from '@repo/common/money-format'
import { PHONE_USAGE_CURRENCY } from '@repo/common/phone-usage'
import { Button } from '@repo/ui/button'
import {
	Frame,
	FrameDescription,
	FrameHeader,
	FramePanel,
	FrameTitle,
} from '@repo/ui/frame'
import { Link } from 'react-router'

export type PhoneUsageCardView = {
	orgSlug: string
	periodKey: string
	minutesUsed: number
	minutesIncluded: number
	minutesExtra: number
	estimatedCostMinor: number
	final: boolean
}

/**
 * Billing: the phone agent's minutes this month and what the extra ones are
 * estimated to cost (#308). It is the line phone usage has on the billing page,
 * and it links back to the Usage page for the detail. Counts and durations only.
 */
export function PhoneUsageCard({ view }: { view: PhoneUsageCardView }) {
	const { i18n } = useLingui()
	const money = formatMinor(
		view.estimatedCostMinor,
		PHONE_USAGE_CURRENCY,
		i18n.locale,
	)
	const { minutesUsed, minutesIncluded, minutesExtra } = view
	return (
		<Frame>
			<FrameHeader>
				<FrameTitle>
					<Trans>Phone agent usage</Trans>
				</FrameTitle>
				<FrameDescription>
					{view.final ? (
						<Trans>Minutes your phone agent answered last month.</Trans>
					) : (
						<Trans>
							Minutes your phone agent has answered this month. Figures are
							estimates until the month closes.
						</Trans>
					)}
				</FrameDescription>
			</FrameHeader>
			<FramePanel>
				<div
					className="flex flex-wrap items-center justify-between gap-3 text-sm"
					data-testid="phone-usage-line"
				>
					<span>
						<Trans>
							{minutesUsed} of {minutesIncluded} included minutes used
						</Trans>
						{view.minutesExtra > 0 ? (
							<span className="text-muted-foreground">
								{' · '}
								<Trans>
									{minutesExtra} extra, about {money}
								</Trans>
							</span>
						) : null}
					</span>
					<Button
						variant="outline"
						size="sm"
						render={<Link to={`/${view.orgSlug}/phone-agent/usage`} />}
					>
						<Trans>See usage</Trans>
					</Button>
				</div>
			</FramePanel>
		</Frame>
	)
}
