import { msg, Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	DEFAULT_BIRTHDAY_DAYS_BEFORE,
	MAX_BIRTHDAY_DAYS_BEFORE,
} from '@repo/common/birthday'
import { Input } from '@repo/ui/input'
import { Label } from '@repo/ui/label'

interface BirthdayTriggerSettingsProps {
	config: Record<string, unknown>
	onChange: (key: string, value: unknown) => void
	/** Organization zone when the host knows it; otherwise UTC. */
	defaultTimeZone?: string
}

/** Days before the birthday and time zone for `birthday_coming_up`. */
export function BirthdayTriggerSettings({
	config,
	onChange,
	defaultTimeZone = 'UTC',
}: BirthdayTriggerSettingsProps) {
	const { _ } = useLingui()
	const days =
		typeof config.daysBefore === 'number'
			? config.daysBefore
			: DEFAULT_BIRTHDAY_DAYS_BEFORE
	const zone =
		typeof config.timeZone === 'string' ? config.timeZone : defaultTimeZone
	return (
		<div className="space-y-4">
			<div className="space-y-1.5">
				<Label htmlFor="birthdayDaysBefore" className="text-xs font-medium">
					<Trans>Days before the birthday</Trans>
				</Label>
				<Input
					id="birthdayDaysBefore"
					type="number"
					min={0}
					max={MAX_BIRTHDAY_DAYS_BEFORE}
					step={1}
					value={days}
					onChange={(e) => {
						const n = Math.floor(Number(e.target.value))
						onChange(
							'daysBefore',
							Number.isFinite(n)
								? Math.min(Math.max(n, 0), MAX_BIRTHDAY_DAYS_BEFORE)
								: DEFAULT_BIRTHDAY_DAYS_BEFORE,
						)
					}}
					className="h-11"
				/>
			</div>
			<div className="space-y-1.5">
				<Label htmlFor="birthdayTimeZone" className="text-xs font-medium">
					<Trans>Time zone</Trans>
				</Label>
				<Input
					id="birthdayTimeZone"
					placeholder={_(msg`e.g. America/New_York`)}
					value={zone}
					onChange={(e) => onChange('timeZone', e.target.value.trim())}
					className="h-11"
				/>
			</div>
		</div>
	)
}
