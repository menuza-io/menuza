import { Trans, t } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { Alert, AlertDescription, AlertTitle } from '@repo/ui/alert'
import { Button } from '@repo/ui/button'
import { useEffect, useRef, useState } from 'react'
import {
	type MyAnnouncement,
	type MyScheduleApi,
} from '#app/utils/my-schedule/my-schedule-api.ts'
import { describeMyScheduleError } from '#app/utils/my-schedule/my-schedule-messages.ts'

/**
 * Announcements from the manager that are still showing and meant for
 * this person. "Got it" records that they read it, and takes it off this list.
 * No replies. The words are plain text, never HTML.
 */
export function AnnouncementsView({
	api,
	announcements,
	locale,
	onChanged,
}: {
	api: MyScheduleApi
	announcements: readonly MyAnnouncement[]
	locale: string
	onChanged: () => void
}) {
	const { _ } = useLingui()
	const [busy, setBusy] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [message, setMessage] = useState('')
	const statusRef = useRef<HTMLParagraphElement>(null)
	// Focus the confirmation once it is on screen: the button that had focus is
	// gone by then.
	useEffect(() => {
		if (message) statusRef.current?.focus()
	}, [message])
	// A card disappears when its notice expires while the page is open.
	const [now, setNow] = useState(() => Date.now())
	const unread = announcements.filter(
		(item) => item.readAt === null && item.expiresAt > now,
	)
	useEffect(() => {
		const next = announcements
			.filter((item) => item.readAt === null && item.expiresAt > now)
			.map((item) => item.expiresAt)
		if (next.length === 0) return
		// Timers longer than ~24 days overflow; check again at least daily.
		const wait = Math.min(Math.min(...next) - Date.now() + 50, 86_400_000)
		const timer = setTimeout(() => setNow(Date.now()), Math.max(wait, 50))
		return () => clearTimeout(timer)
	}, [announcements, now])
	// A locked phone freezes timers and does not count the time: look at the
	// clock again whenever the page comes back.
	useEffect(() => {
		const refresh = () => {
			if (document.visibilityState === 'visible') setNow(Date.now())
		}
		document.addEventListener('visibilitychange', refresh)
		window.addEventListener('focus', refresh)
		window.addEventListener('pageshow', refresh)
		return () => {
			document.removeEventListener('visibilitychange', refresh)
			window.removeEventListener('focus', refresh)
			window.removeEventListener('pageshow', refresh)
		}
	}, [])
	const shownUntil = (ms: number) =>
		new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(ms)

	async function gotIt(id: string) {
		setBusy(id)
		setError(null)
		setMessage('')
		try {
			await api.readAnnouncement(id)
			// The button that had focus goes away: announce, and keep focus here.
			setMessage(_(t`Marked as read.`))
			onChanged()
		} catch (failure) {
			setError(describeMyScheduleError(failure, _))
			// It may have been taken down or expired meanwhile: show the real list.
			onChanged()
		} finally {
			setBusy(null)
		}
	}

	// The live region stays mounted (and out of the layout) so it is announced
	// and can take focus after the last card is gone; the section itself only
	// exists while there is something to show.
	const status = (
		<p ref={statusRef} role="status" tabIndex={-1} className="sr-only">
			{message}
		</p>
	)
	if (unread.length === 0 && !error) return status

	return (
		<>
			{status}
			<section
				className="flex flex-col gap-2"
				aria-label={_(t`Announcements`)}
				data-testid="my-announcements"
			>
				{unread.map((item) => {
					const until = shownUntil(item.expiresAt)
					return (
						<Alert key={item.id} role="status">
							<AlertTitle className="wrap-anywhere">{item.title}</AlertTitle>
							<AlertDescription>
								<div className="flex flex-col gap-3">
									<p className="text-sm wrap-anywhere whitespace-pre-wrap">
										{item.body}
									</p>
									<div className="flex flex-wrap items-center justify-between gap-2">
										<span className="text-muted-foreground text-xs">
											<Trans>
												Shown until <bdi>{until}</bdi>
											</Trans>
										</span>
										<Button
											type="button"
											disabled={busy === item.id}
											onClick={() => void gotIt(item.id)}
										>
											<Trans>Got it</Trans>
										</Button>
									</div>
								</div>
							</AlertDescription>
						</Alert>
					)
				})}
				{error ? (
					<p role="alert" className="text-destructive text-sm">
						{error}
					</p>
				) : null}
			</section>
		</>
	)
}
