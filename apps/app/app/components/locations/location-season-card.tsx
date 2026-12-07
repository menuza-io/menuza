import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { Button } from '@repo/ui/button'
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@repo/ui/card'
import { Icon } from '@repo/ui/icon'
import { Input } from '@repo/ui/input'
import { Label } from '@repo/ui/label'
import { useEffect, useId, useState } from 'react'
import { Link, useFetcher } from 'react-router'

type View = {
	name?: string
	isActive?: boolean
	paused?: boolean
	pausedSince?: string | null
	resumesOn?: string | null
	today?: string
	earliestResumeDate?: string
	canChange?: boolean
	ok?: boolean
	error?: string
	bookings?: number | null
}

const ERRORS: Record<string, ReturnType<typeof msg>> = {
	last_active_location: msg`This is your only active location, so it cannot be paused. To stop billing, pause the subscription from the billing portal instead.`,
	future_bookings_exist: msg`There are still bookings at this location. Cancel or move them first, then pause it.`,
	invalid_pause_length: msg`A season pause lasts at least 30 days and at most 9 months.`,
	bookings_check_unavailable: msg`We could not check this location's bookings right now. Nothing was paused. Try again in a moment.`,
	already_paused: msg`This location is already paused.`,
	not_paused: msg`This location is not paused.`,
	location_inactive: msg`This location is switched off. Switch it on to pause it for the season.`,
}

function formatDay(day: string, locale: string) {
	const [y = 1970, m = 1, d = 1] = day.split('-').map(Number)
	try {
		return new Intl.DateTimeFormat(locale, {
			dateStyle: 'long',
			timeZone: 'UTC',
		}).format(new Date(Date.UTC(y, m - 1, d)))
	} catch {
		return day
	}
}

/**
 * Settings, Locations, a location: "Pause season" (#128). A seasonal location
 * takes no orders or bookings and is not billed until it resumes, on the date
 * chosen or by hand; every setting and all data are kept. The server refuses
 * the pause of the only active location, one with bookings in the window, and a
 * length under 30 days or over 9 months, and says why.
 */
export function LocationSeasonCard({
	orgSlug,
	locationId,
}: {
	orgSlug: string
	locationId: string
}) {
	const { _, i18n } = useLingui()
	const baseId = useId()
	const url = `/${orgSlug}/settings/locations/${locationId}/season`
	const fetcher = useFetcher<View>()
	const [view, setView] = useState<View | null>(null)
	const [mode, setMode] = useState<'date' | 'manual'>('date')
	const [date, setDate] = useState('')

	useEffect(() => {
		if (fetcher.state === 'idle' && !fetcher.data && !view) {
			void fetcher.load(url)
		}
	}, [fetcher, url, view])
	useEffect(() => {
		if (!fetcher.data) return
		if (fetcher.data.paused !== undefined) setView(fetcher.data)
	}, [fetcher.data])
	useEffect(() => {
		if (view?.earliestResumeDate && !date) setDate(view.earliestResumeDate)
	}, [view, date])

	if (!view) return null
	const saving = fetcher.state !== 'idle'
	const canChange = view.canChange === true
	const failed = fetcher.state === 'idle' && fetcher.data?.ok === false
	const errorText =
		failed && fetcher.data?.error
			? ERRORS[fetcher.data.error]
				? _(ERRORS[fetcher.data.error]!)
				: _(msg`That did not work. Try again.`)
			: null
	const reopens = view.resumesOn ? formatDay(view.resumesOn, i18n.locale) : ''
	const submit = (fields: Record<string, string>) =>
		void fetcher.submit(fields, { method: 'POST', action: url })

	return (
		<Card
			data-testid="location-season-card"
			data-paused={view.paused ? 'true' : 'false'}
		>
			<CardHeader>
				<CardTitle className="flex items-center gap-2 text-base">
					<Icon name="calendar" className="size-4" />
					<Trans>Pause season</Trans>
				</CardTitle>
				<CardDescription>
					<Trans>
						For a place that closes for months. While paused it takes no orders
						or bookings, its site page says it is closed for the season, and it
						is not billed. Nothing is deleted.
					</Trans>
				</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				{view.paused ? (
					<>
						<p className="text-sm" data-testid="season-state">
							{view.resumesOn ? (
								<Trans>Paused. It reopens on {reopens}.</Trans>
							) : (
								<Trans>Paused until you resume it (nine months at most).</Trans>
							)}
						</p>
						<Button
							type="button"
							disabled={!canChange || saving}
							onClick={() => submit({ intent: 'resume' })}
							data-testid="season-resume"
						>
							<Trans>Resume now</Trans>
						</Button>
					</>
				) : (
					<>
						<fieldset className="grid gap-2">
							<legend className="sr-only">
								<Trans>When does it reopen?</Trans>
							</legend>
							<label className="flex items-center gap-2 text-sm">
								<input
									type="radio"
									name={`${baseId}-mode`}
									checked={mode === 'date'}
									onChange={() => setMode('date')}
									disabled={!canChange || saving}
								/>
								<Trans>Reopen on a date</Trans>
							</label>
							{mode === 'date' ? (
								<div className="grid gap-1 ps-6">
									<Label htmlFor={`${baseId}-date`}>
										<Trans>Back on</Trans>
									</Label>
									<Input
										id={`${baseId}-date`}
										type="date"
										className="max-w-xs"
										min={view.earliestResumeDate}
										value={date}
										disabled={!canChange || saving}
										aria-invalid={errorText ? true : undefined}
										aria-describedby={errorText ? `${baseId}-error` : undefined}
										onChange={(event) => setDate(event.target.value)}
									/>
								</div>
							) : null}
							<label className="flex items-center gap-2 text-sm">
								<input
									type="radio"
									name={`${baseId}-mode`}
									checked={mode === 'manual'}
									onChange={() => setMode('manual')}
									disabled={!canChange || saving}
								/>
								<Trans>Until I resume it</Trans>
							</label>
						</fieldset>
						<Button
							type="button"
							disabled={!canChange || saving || (mode === 'date' && !date)}
							onClick={() =>
								submit({
									intent: 'pause',
									resumeDate: mode === 'date' ? date : '',
								})
							}
							data-testid="season-pause"
						>
							<Trans>Pause this location</Trans>
						</Button>
					</>
				)}
				{!canChange ? (
					<p className="text-muted-foreground text-sm">
						<Trans>Ask an owner to change this.</Trans>
					</p>
				) : null}
				{errorText ? (
					<p
						id={`${baseId}-error`}
						role="alert"
						className="text-destructive text-sm"
						data-testid="season-error"
					>
						{errorText}{' '}
						{fetcher.data?.error === 'future_bookings_exist' ? (
							<Link
								to={`/${orgSlug}/reservations/calendar`}
								className="underline"
								data-testid="season-bookings-link"
							>
								<Trans>See the bookings</Trans>
							</Link>
						) : null}
					</p>
				) : null}
			</CardContent>
		</Card>
	)
}
