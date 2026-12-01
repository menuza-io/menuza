import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	PHONE_ALERT_PERCENTS,
	type UsageSettingsInput,
	PHONE_USAGE_CURRENCY,
} from '@repo/common/phone-usage'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { Card, CardContent } from '@repo/ui/card'
import { Input } from '@repo/ui/input'
import { Label } from '@repo/ui/label'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@repo/ui/select'
import { Switch } from '@repo/ui/switch'
import { useEffect, useState } from 'react'
import { useFetcher, useLoaderData } from 'react-router'
import { GeneralErrorBoundary } from '#app/components/error-boundary.tsx'
import { type PhoneAgentSettingsHandle } from '#app/components/phone-agent/settings-nav.tsx'
import { type Route } from './+types/usage.ts'
import { type UsageActionResult } from './usage.server.ts'

import { formatMinor } from '@repo/common/money-format'
export { action, loader } from './usage.server.ts'

export const handle: PhoneAgentSettingsHandle = {
	phoneAgentSettingsTab: 'usage',
}

type LoaderData = Route.ComponentProps['loaderData']

function Figure({
	label,
	value,
	note,
}: {
	label: React.ReactNode
	value: React.ReactNode
	note?: React.ReactNode
}) {
	return (
		<div className="flex flex-col gap-1">
			<dt className="text-muted-foreground text-xs">{label}</dt>
			<dd className="text-2xl leading-none font-semibold tracking-tight tabular-nums">
				{value}
			</dd>
			{note ? <dd className="text-muted-foreground text-xs">{note}</dd> : null}
		</div>
	)
}

/** Minutes per day of the month so far, as bars. The numbers are in the labels. */
function DailyChart({ daily }: { daily: LoaderData['summary']['daily'] }) {
	const { _, i18n } = useLingui()
	const max = Math.max(1, ...daily.map((day) => day.minutes))
	const label = (entry: (typeof daily)[number]) => {
		const { minutes, calls } = entry
		const date = new Intl.DateTimeFormat(i18n.locale, {
			month: 'short',
			day: 'numeric',
			timeZone: 'UTC',
		}).format(new Date(`${entry.day}T00:00:00Z`))
		return _(msg`${date}: ${minutes} minutes, ${calls} calls`)
	}
	return (
		<figure className="flex flex-col gap-2">
			<div
				className="flex h-32 items-end gap-0.5"
				role="img"
				aria-label={_(msg`Minutes of phone agent use per day this month`)}
			>
				{daily.map((day) => (
					<div
						key={day.day}
						title={label(day)}
						className="bg-primary/70 hover:bg-primary min-h-px flex-1 rounded-t-sm transition-colors"
						style={{ height: `${(day.minutes / max) * 100}%` }}
					/>
				))}
			</div>
			<figcaption className="text-muted-foreground text-xs">
				<Trans>Minutes per day. Hover a bar for the day.</Trans>
			</figcaption>
			{/* The same figures as text, for screen readers and keyboards. */}
			<ul className="sr-only">
				{daily.map((day) => (
					<li key={day.day}>{label(day)}</li>
				))}
			</ul>
		</figure>
	)
}

export default function PhoneAgentUsage() {
	const data = useLoaderData<LoaderData>()
	const { summary, guards, locationNames, regionSupported } = data
	const { _, i18n } = useLingui()
	const fetcher = useFetcher<UsageActionResult>()
	const money = (minor: number) =>
		formatMinor(minor, PHONE_USAGE_CURRENCY, i18n.locale)
	const resets = new Intl.DateTimeFormat(i18n.locale, {
		dateStyle: 'long',
		timeZone: 'UTC',
	}).format(new Date(summary.resetsAt))
	const monthName = new Intl.DateTimeFormat(i18n.locale, {
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC',
	}).format(new Date(`${summary.periodKey}-01T00:00:00Z`))

	const [alertPercent, setAlertPercent] = useState<string>(
		guards.alertPercent == null ? 'off' : String(guards.alertPercent),
	)
	const [capEnabled, setCapEnabled] = useState(guards.capEnabled)
	const [capMinutes, setCapMinutes] = useState(
		guards.capMinutes == null ? '' : String(guards.capMinutes),
	)
	// Follow what was saved (another tab, or this save coming back).
	useEffect(() => {
		setAlertPercent(
			guards.alertPercent == null ? 'off' : String(guards.alertPercent),
		)
		setCapEnabled(guards.capEnabled)
		setCapMinutes(guards.capMinutes == null ? '' : String(guards.capMinutes))
	}, [guards.alertPercent, guards.capEnabled, guards.capMinutes])

	const capValue = capMinutes.trim() === '' ? null : Number(capMinutes)
	const capInvalid =
		capEnabled &&
		capValue !== null &&
		(!Number.isInteger(capValue) || capValue < 1)
	const dirty =
		alertPercent !==
			(guards.alertPercent == null ? 'off' : String(guards.alertPercent)) ||
		capEnabled !== guards.capEnabled ||
		(capEnabled && capValue !== guards.capMinutes)
	const saving = fetcher.state !== 'idle'

	const save = () => {
		const settings: UsageSettingsInput = {
			alertPercent: alertPercent === 'off' ? null : Number(alertPercent),
			capEnabled,
			capMinutes: capEnabled ? capValue : null,
		}
		void fetcher.submit(
			{ intent: 'save-usage-settings', settings },
			{ method: 'POST', encType: 'application/json' },
		)
	}

	const alertItems = [
		{ value: 'off', label: _(msg`Don't tell me`) },
		...PHONE_ALERT_PERCENTS.map((percent) => ({
			value: String(percent),
			label: _(msg`Tell me at ${percent}% of my included minutes`),
		})),
	]
	const included = summary.minutesIncluded
	const { minutesUsed, minutesExtra, calls, projectedMinutes } = summary
	const extraRate = money(summary.extraMinuteMinor)
	const projectedCost = money(summary.projectedCostMinor)

	return (
		<div className="flex flex-col gap-8">
			{regionSupported ? null : (
				<p className="text-muted-foreground text-sm">
					<Trans>
						The phone agent runs on US infrastructure, so there is nothing to
						show for your data region.
					</Trans>
				</p>
			)}

			<section className="flex flex-col gap-4" aria-labelledby="usage-heading">
				<div className="flex flex-wrap items-center gap-2">
					<h2 id="usage-heading" className="text-lg font-semibold">
						{monthName}
					</h2>
					{summary.final ? (
						<Badge variant="secondary">
							<Trans>Final</Trans>
						</Badge>
					) : (
						<Badge variant="outline">
							<Trans>Estimated</Trans>
						</Badge>
					)}
				</div>
				<p className="text-muted-foreground text-sm">
					{summary.final ? (
						<Trans>This month is closed and these figures are final.</Trans>
					) : (
						<Trans>
							These figures are estimates until the month closes on {resets}.
							Minutes are rounded up for each location.
						</Trans>
					)}
				</p>

				<Card>
					<CardContent>
						<dl className="grid grid-cols-2 gap-6 md:grid-cols-4">
							<Figure
								label={<Trans>Minutes used</Trans>}
								value={minutesUsed}
								note={
									<Trans>
										{calls} calls, {included} included
									</Trans>
								}
							/>
							<Figure
								label={<Trans>Extra minutes</Trans>}
								value={minutesExtra}
								note={<Trans>{extraRate} each beyond what is included</Trans>}
							/>
							<Figure
								label={
									summary.final ? (
										<Trans>Extra usage cost</Trans>
									) : (
										<Trans>Extra usage cost (estimated)</Trans>
									)
								}
								value={money(summary.estimatedCostMinor)}
							/>
							{summary.final ? (
								<Figure
									label={<Trans>Included in your plan</Trans>}
									value={included}
								/>
							) : (
								<Figure
									label={<Trans>Projected month end</Trans>}
									value={projectedMinutes}
									note={<Trans>about {projectedCost} extra</Trans>}
								/>
							)}
						</dl>
						{included > 0 ? (
							<div className="mt-5 flex flex-col gap-1.5">
								<div
									className="bg-muted h-2 overflow-hidden rounded-full"
									role="progressbar"
									aria-valuemin={0}
									aria-valuemax={included}
									aria-valuenow={Math.min(summary.minutesUsed, included)}
									aria-label={_(msg`Share of the included minutes used`)}
								>
									<div
										className={
											summary.minutesUsed > included
												? 'bg-destructive h-full'
												: 'bg-primary h-full'
										}
										style={{
											width: `${Math.min(100, (summary.minutesUsed / included) * 100)}%`,
										}}
									/>
								</div>
								<p className="text-muted-foreground text-xs">
									<Trans>
										{minutesUsed} of {included} included minutes used
									</Trans>
								</p>
							</div>
						) : null}
					</CardContent>
				</Card>
			</section>

			<section className="flex flex-col gap-3" aria-labelledby="daily-heading">
				<h2 id="daily-heading" className="text-sm font-medium">
					<Trans>Day by day</Trans>
				</h2>
				<Card>
					<CardContent>
						<DailyChart daily={summary.daily} />
					</CardContent>
				</Card>
			</section>

			<section
				className="flex flex-col gap-3"
				aria-labelledby="locations-heading"
			>
				<h2 id="locations-heading" className="text-sm font-medium">
					<Trans>By location</Trans>
				</h2>
				{summary.locations.length === 0 ? (
					<p className="text-muted-foreground text-sm">
						<Trans>No calls this month yet.</Trans>
					</p>
				) : (
					<ul className="bg-card divide-y overflow-hidden rounded-xl border">
						{summary.locations.map((location) => {
							const { minutes, calls: locationCalls } = location
							return (
								<li
									key={location.locationKey || 'none'}
									className="flex items-center justify-between gap-4 px-4 py-3 text-sm"
									data-testid="usage-location"
								>
									<span className="font-medium">
										{location.locationKey
											? (locationNames[location.locationKey] ?? _(msg`Other`))
											: _(msg`Not tied to a location`)}
									</span>
									<span className="text-muted-foreground tabular-nums">
										<Trans>
											{minutes} minutes, {locationCalls} calls
										</Trans>
									</span>
								</li>
							)
						})}
					</ul>
				)}
			</section>

			<section className="flex flex-col gap-3" aria-labelledby="limits-heading">
				<h2 id="limits-heading" className="text-sm font-medium">
					<Trans>Spending alert and limit</Trans>
				</h2>
				<Card>
					<CardContent className="flex flex-col gap-5">
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="usage-alert">
								<Trans>Spending alert</Trans>
							</Label>
							<Select
								items={alertItems}
								value={alertPercent}
								disabled={saving}
								onValueChange={(value) => {
									if (value) setAlertPercent(String(value))
								}}
							>
								<SelectTrigger id="usage-alert" className="w-full sm:w-80">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{alertItems.map((item) => (
										<SelectItem key={item.value} value={item.value}>
											{item.label}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
							<p className="text-muted-foreground text-xs">
								<Trans>
									We email and notify the people who manage billing, once a
									month.
								</Trans>
							</p>
						</div>

						<div className="flex flex-col gap-3">
							<div className="flex items-center justify-between gap-4">
								<Label htmlFor="usage-cap">
									<Trans>Stop answering with AI at my limit</Trans>
								</Label>
								<Switch
									id="usage-cap"
									checked={capEnabled}
									disabled={saving}
									aria-describedby="usage-cap-hint"
									onCheckedChange={(checked) => setCapEnabled(checked)}
								/>
							</div>
							<p id="usage-cap-hint" className="text-muted-foreground text-xs">
								<Trans>
									At the limit, new calls go to your staff phone instead of the
									agent, and the people who manage billing are told. It starts
									again next month.
								</Trans>
							</p>
							{capEnabled ? (
								<div className="flex flex-col gap-1.5">
									<Label htmlFor="usage-cap-minutes">
										<Trans>Limit in minutes per month</Trans>
									</Label>
									<Input
										id="usage-cap-minutes"
										type="number"
										min={1}
										className="w-40"
										placeholder={String(included)}
										value={capMinutes}
										disabled={saving}
										aria-invalid={capInvalid ? true : undefined}
										onChange={(event) => setCapMinutes(event.target.value)}
									/>
									<p className="text-muted-foreground text-xs">
										<Trans>
											Leave empty to use the {included} minutes your plan
											includes.
										</Trans>
									</p>
								</div>
							) : null}
						</div>

						<div className="flex flex-wrap items-center gap-3">
							<Button
								type="button"
								disabled={!dirty || saving || capInvalid}
								onClick={save}
							>
								{saving ? <Trans>Saving…</Trans> : <Trans>Save</Trans>}
							</Button>
							{fetcher.state === 'idle' && fetcher.data?.ok && !dirty ? (
								<span role="status" className="text-muted-foreground text-xs">
									<Trans>Saved</Trans>
								</span>
							) : null}
							{fetcher.state === 'idle' && fetcher.data && !fetcher.data.ok ? (
								<span role="alert" className="text-destructive text-xs">
									<Trans>That couldn't be saved. Check the numbers.</Trans>
								</span>
							) : null}
						</div>
					</CardContent>
				</Card>
			</section>
		</div>
	)
}

export function ErrorBoundary() {
	return <GeneralErrorBoundary />
}
