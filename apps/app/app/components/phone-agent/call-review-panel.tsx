import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	CALL_REVIEW_NOTE_MAX,
	CALL_REVIEW_REASONS,
	type CallReviewReason,
	type CallReviewVerdict,
} from '@repo/phone-agent'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { Checkbox } from '@repo/ui/checkbox'
import { Icon } from '@repo/ui/icon'
import { Textarea } from '@repo/ui/textarea'
import { useEffect, useId, useState } from 'react'
import { phoneCallsErrorMessage } from '#app/hooks/use-phone-calls.ts'
import {
	type CallReview,
	callReviewResponseSchema,
	callReviewStatsSchema,
	formatDuration,
	REVIEW_REASON_LABELS,
	topReviewReason,
} from './call-data.ts'

type CallsClient = (path: string, init?: RequestInit) => Promise<unknown>

type TranscriptLine = {
	role: 'agent' | 'caller'
	text: string
	at?: number | null
}

/**
 * "How did the agent do?" (#354): Good or Needs improvement, with reasons, a
 * note and the transcript line it refers to. One review per member, editable;
 * everyone who can read calls sees the others'. The note may hold guest
 * details and is stored in the region with the call. A failed save keeps what
 * the member typed.
 */
export function CallReviewPanel({
	callId,
	reviews,
	canUpdate,
	request,
	transcript,
	referenceLine,
	onReferenceLine,
	onChanged,
}: {
	callId: string
	reviews: CallReview[]
	canUpdate: boolean
	request: CallsClient
	transcript: TranscriptLine[] | null
	/** The transcript line chosen for this review, or null. */
	referenceLine: number | null
	onReferenceLine: (index: number | null) => void
	/** The member's own review after a save (`null` once withdrawn). */
	onChanged: (review: CallReview | null) => void
}) {
	const { _ } = useLingui()
	const mine = reviews.find((review) => review.mine) ?? null
	const others = reviews.filter((review) => !review.mine)
	const noteId = useId()

	const [verdict, setVerdict] = useState<CallReviewVerdict | null>(
		mine?.verdict ?? null,
	)
	const [reasons, setReasons] = useState<CallReviewReason[]>(
		mine?.reasons ?? [],
	)
	const [note, setNote] = useState(mine?.note ?? '')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [saved, setSaved] = useState(false)

	// Pick up the saved review once when it arrives (the detail loads after
	// the panel mounts), without overwriting what the member is typing.
	const mineId = mine?.id ?? null
	useEffect(() => {
		setVerdict(mine?.verdict ?? null)
		setReasons(mine?.reasons ?? [])
		setNote(mine?.note ?? '')
		if (mine) onReferenceLine(mine.transcriptOffset)
		setError(null)
		// eslint-disable-next-line react-hooks/exhaustive-deps -- only when the review itself changes identity
	}, [mineId, callId])

	const referenced =
		referenceLine != null ? (transcript?.[referenceLine] ?? null) : null
	const needsReasons = verdict === 'needs_improvement' && reasons.length === 0
	const canSave = canUpdate && verdict !== null && !needsReasons && !pending

	const save = async () => {
		if (!verdict) return
		setPending(true)
		setError(null)
		setSaved(false)
		try {
			const result = callReviewResponseSchema.parse(
				await request(`/${encodeURIComponent(callId)}/review`, {
					method: 'PUT',
					body: JSON.stringify({
						verdict,
						reasons: verdict === 'good' ? [] : reasons,
						note: verdict === 'good' ? null : note.trim() || null,
						transcriptOffset: verdict === 'good' ? null : referenceLine,
					}),
				}),
			)
			setSaved(true)
			onChanged(result.review)
		} catch (cause) {
			// Keep the choices: the member only has to press Save again.
			setError(
				phoneCallsErrorMessage(
					cause,
					_(msg`Could not save your review. Try again.`),
				),
			)
		} finally {
			setPending(false)
		}
	}

	const withdraw = async () => {
		setPending(true)
		setError(null)
		try {
			await request(`/${encodeURIComponent(callId)}/review`, {
				method: 'DELETE',
			})
			setVerdict(null)
			setReasons([])
			setNote('')
			onReferenceLine(null)
			onChanged(null)
		} catch (cause) {
			setError(
				phoneCallsErrorMessage(
					cause,
					_(msg`Could not remove your review. Try again.`),
				),
			)
		} finally {
			setPending(false)
		}
	}

	const toggleReason = (reason: CallReviewReason, on: boolean) =>
		setReasons((current) =>
			on
				? [...current, reason].filter(
						(value, index, all) => all.indexOf(value) === index,
					)
				: current.filter((value) => value !== reason),
		)

	return (
		<section
			aria-labelledby={`${noteId}-heading`}
			className="flex flex-col gap-3 rounded-lg border p-4"
		>
			<h3 id={`${noteId}-heading`} className="text-sm font-medium">
				<Trans>How did the agent do?</Trans>
			</h3>

			{canUpdate ? (
				<>
					<div className="flex flex-wrap gap-2">
						<Button
							type="button"
							size="sm"
							variant={verdict === 'good' ? 'secondary' : 'outline'}
							aria-pressed={verdict === 'good'}
							disabled={pending}
							onClick={() => {
								setVerdict('good')
								setSaved(false)
							}}
						>
							<Icon name="smile" />
							<Trans>Good</Trans>
						</Button>
						<Button
							type="button"
							size="sm"
							variant={
								verdict === 'needs_improvement' ? 'secondary' : 'outline'
							}
							aria-pressed={verdict === 'needs_improvement'}
							disabled={pending}
							onClick={() => {
								setVerdict('needs_improvement')
								setSaved(false)
							}}
						>
							<Icon name="frown" />
							<Trans>Needs improvement</Trans>
						</Button>
					</div>

					{verdict === 'needs_improvement' ? (
						<div className="flex flex-col gap-3">
							<fieldset className="flex flex-col gap-1.5">
								<legend className="text-xs font-medium">
									<Trans>What went wrong?</Trans>
								</legend>
								{CALL_REVIEW_REASONS.map((reason) => (
									<label
										key={reason}
										className="flex items-center gap-2 py-0.5 text-sm"
									>
										<Checkbox
											checked={reasons.includes(reason)}
											disabled={pending}
											onCheckedChange={(next) => {
												toggleReason(reason, Boolean(next))
												setSaved(false)
											}}
										/>
										{_(REVIEW_REASON_LABELS[reason])}
									</label>
								))}
								{needsReasons ? (
									<p className="text-muted-foreground text-xs">
										<Trans>Choose at least one reason.</Trans>
									</p>
								) : null}
							</fieldset>

							<div className="flex flex-col gap-1.5">
								<label htmlFor={noteId} className="text-xs font-medium">
									<Trans>Note (optional)</Trans>
								</label>
								<Textarea
									id={noteId}
									value={note}
									maxLength={CALL_REVIEW_NOTE_MAX}
									disabled={pending}
									onChange={(event) => {
										setNote(event.target.value)
										setSaved(false)
									}}
								/>
								<p className="text-muted-foreground text-xs">
									<Trans>
										Notes stay with this call and are deleted with it.
									</Trans>
								</p>
							</div>

							<div className="flex flex-col gap-1.5 text-sm">
								{referenced ? (
									<div className="bg-muted flex items-start justify-between gap-2 rounded-md px-3 py-2">
										<p className="text-xs leading-relaxed">
											<span className="font-medium">
												<Trans>About this moment</Trans>
												{referenced.at != null
													? ` · ${formatDuration(referenced.at)}`
													: null}
											</span>
											<br />“{referenced.text.slice(0, 160)}”
										</p>
										<Button
											type="button"
											size="icon-sm"
											variant="ghost"
											aria-label={_(msg`Remove the transcript reference`)}
											onClick={() => onReferenceLine(null)}
										>
											<Icon name="x" />
										</Button>
									</div>
								) : transcript?.length ? (
									<p className="text-muted-foreground text-xs">
										<Trans>
											Select a line in the transcript to say which moment you
											mean.
										</Trans>
									</p>
								) : null}
							</div>
						</div>
					) : null}

					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							size="sm"
							disabled={!canSave}
							onClick={() => void save()}
						>
							{pending ? <Trans>Saving…</Trans> : <Trans>Save review</Trans>}
						</Button>
						{mine ? (
							<Button
								type="button"
								size="sm"
								variant="ghost"
								disabled={pending}
								onClick={() => void withdraw()}
							>
								<Trans>Remove my review</Trans>
							</Button>
						) : null}
						{saved ? (
							<span role="status" className="text-muted-foreground text-xs">
								<Trans>Saved</Trans>
							</span>
						) : null}
					</div>
					{error ? (
						<p role="alert" className="text-destructive text-sm">
							{error}
						</p>
					) : null}
				</>
			) : mine ? null : (
				<p className="text-muted-foreground text-sm">
					<Trans>You can read reviews but not write them.</Trans>
				</p>
			)}

			{others.length ? (
				<ul className="flex flex-col gap-2 border-t pt-3">
					{others.map((review) => (
						<li key={review.id} className="flex flex-col gap-1 text-sm">
							<div className="flex flex-wrap items-center gap-1.5">
								<Badge
									variant={
										review.verdict === 'good' ? 'secondary' : 'destructive'
									}
								>
									{review.verdict === 'good' ? (
										<Trans>Good</Trans>
									) : (
										<Trans>Needs improvement</Trans>
									)}
								</Badge>
								<span className="text-muted-foreground text-xs">
									<Trans>A teammate</Trans>
								</span>
							</div>
							{review.reasons.length ? (
								<p className="text-muted-foreground text-xs">
									{review.reasons
										.map((reason) => _(REVIEW_REASON_LABELS[reason]))
										.join(' · ')}
								</p>
							) : null}
							{review.note ? (
								<p className="text-sm whitespace-pre-wrap">{review.note}</p>
							) : null}
						</li>
					))}
				</ul>
			) : null}
		</section>
	)
}

/**
 * "6 calls marked for improvement this week, 3 about wrong or missing
 * answers": counts only, read from the region (#354). Renders nothing until
 * something was marked, and nothing when the count cannot be read.
 */
export function ReviewWeekSummary({
	request,
	revision,
	onShow,
}: {
	request: CallsClient
	/** Bumped when a review changes, so the count follows. */
	revision: number
	onShow?: () => void
}) {
	const { _ } = useLingui()
	const [stats, setStats] = useState<ReturnType<
		typeof callReviewStatsSchema.parse
	> | null>(null)
	useEffect(() => {
		const controller = new AbortController()
		void request('/review-stats?days=7', { signal: controller.signal })
			.then((payload) => {
				const parsed = callReviewStatsSchema.safeParse(payload)
				if (!controller.signal.aborted && parsed.success) setStats(parsed.data)
			})
			.catch(() => {
				/* The count is a convenience: a failure shows nothing. */
			})
		return () => controller.abort()
	}, [request, revision])

	if (!stats || stats.needsImprovement === 0) return null
	const top = topReviewReason(stats)
	const total = stats.needsImprovement
	const topTotal = top?.total ?? 0
	const topLabel = top ? _(REVIEW_REASON_LABELS[top.reason]).toLowerCase() : ''
	return (
		<div
			role="status"
			className="bg-card flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm"
		>
			<p>
				{top ? (
					<Trans>
						{total} calls marked for improvement this week, {topTotal} about{' '}
						{topLabel}.
					</Trans>
				) : (
					<Trans>{total} calls marked for improvement this week.</Trans>
				)}
			</p>
			{onShow ? (
				<Button type="button" variant="outline" size="sm" onClick={onShow}>
					<Trans>Show them</Trans>
				</Button>
			) : null}
		</div>
	)
}
