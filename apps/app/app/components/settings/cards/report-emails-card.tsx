import { Trans, useLingui } from '@lingui/react/macro'
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@repo/ui/card'
import { Switch } from '@repo/ui/switch'
import { useFetcher } from 'react-router'

export type ReportEmailRow = {
	scheduleId: string
	title: string | null
	builtIn: string | null
	cadence: string
	weekday: number | null
	hour: number
	timeZone: string
	subscribed: boolean
}

/**
 * Settings, Notifications: "Report emails" (#121). Lists the scheduled
 * reports that email this member, each with an Unsubscribe switch. The same
 * switch is the one-click link in each email.
 */
export function ReportEmailsCard({
	orgSlug,
	schedules,
}: {
	orgSlug: string
	schedules: ReportEmailRow[]
}) {
	return (
		<Card data-testid="report-emails-card">
			<CardHeader>
				<CardTitle>
					<Trans>Report emails</Trans>
				</CardTitle>
				<CardDescription>
					<Trans>
						Scheduled reports that are emailed to you. Every email also has a
						one-click unsubscribe link.
					</Trans>
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-3">
				{schedules.map((row) => (
					<ReportEmailItem key={row.scheduleId} orgSlug={orgSlug} row={row} />
				))}
			</CardContent>
		</Card>
	)
}

// One fetcher per row, so a slow or failed save on one schedule never shows
// up on, or blocks, another.
function ReportEmailItem({
	orgSlug,
	row,
}: {
	orgSlug: string
	row: ReportEmailRow
}) {
	const { t, i18n } = useLingui()
	const fetcher = useFetcher<{ ok: boolean }>()
	const failed = fetcher.state === 'idle' && fetcher.data?.ok === false
	const titleId = `report-email-title-${row.scheduleId}`
	const cadence =
		row.cadence === 'daily'
			? t`daily`
			: row.cadence === 'weekly'
				? t`weekly`
				: t`monthly`
	const time = `${String(row.hour).padStart(2, '0')}:00`
	const zone = row.timeZone
	const weekday =
		row.cadence === 'weekly' && row.weekday !== null
			? new Intl.DateTimeFormat(i18n.locale, {
					weekday: 'long',
					timeZone: 'UTC',
				}).format(new Date(Date.UTC(2023, 0, 1 + row.weekday)))
			: null
	const when = weekday
		? t`${weekday} at ${time} (${zone})`
		: t`at ${time} (${zone})`
	return (
		<div className="flex flex-col gap-1">
			<label className="flex items-center justify-between gap-3 text-sm">
				<span id={titleId} className="min-w-0 flex-1 wrap-anywhere">
					{row.builtIn ? t`Daily summary` : (row.title ?? t`Report`)}{' '}
					<span className="text-muted-foreground">
						({cadence}, {when})
					</span>
				</span>
				<Switch
					checked={row.subscribed}
					onCheckedChange={(next) =>
						void fetcher.submit(
							{
								intent: 'schedule',
								scheduleId: row.scheduleId,
								subscribed: next,
							},
							{
								method: 'post',
								encType: 'application/json',
								action: `/${orgSlug}/reports/email-preferences`,
							},
						)
					}
					aria-labelledby={titleId}
					data-testid={`report-email-${row.scheduleId}`}
				/>
			</label>
			{failed ? (
				<p
					role="alert"
					className="text-destructive text-xs"
					data-testid={`report-email-error-${row.scheduleId}`}
				>
					<Trans>Could not save your choice. Try again.</Trans>
				</p>
			) : null}
		</div>
	)
}
