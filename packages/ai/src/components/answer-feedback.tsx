'use client'

import { t } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import {
	ASSISTANT_DOWN_REASONS,
	ASSISTANT_NOTE_MAX,
	type AssistantDownReason,
	type AssistantRating,
} from '@repo/common/assistant-feedback'
import { cn } from '@repo/ui'
import { Button } from '@repo/ui/button'
import { Checkbox } from '@repo/ui/checkbox'
import { Icon } from '@repo/ui/icon'
import { Textarea } from '@repo/ui/textarea'
import { useEffect, useId, useState } from 'react'

export type AnswerFeedbackValue = {
	rating: AssistantRating
	reasons: AssistantDownReason[]
	note: string | null
}

type Props = {
	/** What the member saved for this answer, or null. */
	saved: AnswerFeedbackValue | null
	/** Saves a rating; rejects when it could not be saved. */
	onSave: (value: AnswerFeedbackValue) => Promise<void>
	/** Withdraws the saved rating; rejects when it could not be removed. */
	onWithdraw: () => Promise<void>
}

/**
 * Thumbs up and down under an assistant answer (#321). Down asks what went
 * wrong (reasons and an optional note); up offers "What was helpful?". A rating
 * can be changed or withdrawn, and a save that fails keeps what the member chose
 * and typed, with a button to try again.
 */
export function AnswerFeedback({ saved, onSave, onWithdraw }: Props) {
	const { _ } = useLingui()
	const noteId = useId()
	const [rating, setRating] = useState<AssistantRating | null>(
		saved?.rating ?? null,
	)
	const [reasons, setReasons] = useState<AssistantDownReason[]>(
		saved?.reasons ?? [],
	)
	const [note, setNote] = useState(saved?.note ?? '')
	// The form (reasons and note) is open: always for a down that is not saved yet.
	const [open, setOpen] = useState(saved === null)
	const [pending, setPending] = useState(false)
	const [failed, setFailed] = useState(false)
	const [justSaved, setJustSaved] = useState(false)

	// Follow a saved value that arrives later (a restored chat).
	const savedKey = saved ? JSON.stringify(saved) : ''
	useEffect(() => {
		if (!saved) return
		setRating(saved.rating)
		setReasons(saved.reasons)
		setNote(saved.note ?? '')
		// eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by its content
	}, [savedKey])

	const reasonLabels: Record<AssistantDownReason, string> = {
		wrong_information: _(t`Wrong information`),
		wrong_action: _(t`Did the wrong thing`),
		wrong_location: _(t`Wrong location`),
		too_slow: _(t`Too slow`),
		did_not_understand: _(t`Did not understand`),
		other: _(t`Other`),
	}

	const save = async (next: AnswerFeedbackValue) => {
		setPending(true)
		setFailed(false)
		setJustSaved(false)
		try {
			await onSave(next)
			setJustSaved(true)
			return true
		} catch {
			// The choices stay on screen: pressing the button again retries.
			setFailed(true)
			return false
		} finally {
			setPending(false)
		}
	}

	const chooseUp = async () => {
		if (pending) return
		if (saved?.rating === 'up') {
			// Pressing the thumb that is already saved takes it back.
			setPending(true)
			setFailed(false)
			try {
				await onWithdraw()
				setRating(null)
				setReasons([])
				setNote('')
				setOpen(true)
				setJustSaved(false)
			} catch {
				setFailed(true)
			} finally {
				setPending(false)
			}
			return
		}
		setRating('up')
		setReasons([])
		setOpen(true)
		await save({ rating: 'up', reasons: [], note: null })
	}

	const chooseDown = async () => {
		if (pending) return
		if (saved?.rating === 'down') {
			setPending(true)
			setFailed(false)
			try {
				await onWithdraw()
				setRating(null)
				setReasons([])
				setNote('')
				setOpen(true)
				setJustSaved(false)
			} catch {
				setFailed(true)
			} finally {
				setPending(false)
			}
			return
		}
		setRating('down')
		setOpen(true)
		setJustSaved(false)
	}

	const send = async () => {
		if (!rating) return
		const ok = await save({
			rating,
			reasons: rating === 'down' ? reasons : [],
			note: note.trim() || null,
		})
		if (ok) setOpen(false)
	}

	const toggleReason = (reason: AssistantDownReason, on: boolean) =>
		setReasons((current) =>
			on
				? [...new Set([...current, reason])]
				: current.filter((value) => value !== reason),
		)

	return (
		<div className="mt-1 flex flex-col gap-2" data-slot="answer-feedback">
			<div className="flex items-center gap-1">
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-pressed={rating === 'up'}
					aria-label={_(t`Good answer`)}
					title={_(t`Good answer`)}
					disabled={pending}
					onClick={() => void chooseUp()}
					className={cn(
						'text-muted-foreground',
						rating === 'up' && 'text-primary',
					)}
				>
					<Icon name="thumbs-up" className="size-4" />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					aria-pressed={rating === 'down'}
					aria-label={_(t`Bad answer`)}
					title={_(t`Bad answer`)}
					disabled={pending}
					onClick={() => void chooseDown()}
					className={cn(
						'text-muted-foreground',
						rating === 'down' && 'text-destructive',
					)}
				>
					<Icon name="thumbs-down" className="size-4" />
				</Button>
				{justSaved && !failed ? (
					<span role="status" className="text-muted-foreground text-xs">
						<Trans>Thanks for the feedback</Trans>
					</span>
				) : null}
				{saved && !open ? (
					<Button
						type="button"
						variant="link"
						size="sm"
						className="text-muted-foreground h-auto px-1 text-xs"
						disabled={pending}
						onClick={() => {
							setJustSaved(false)
							setOpen(true)
						}}
					>
						<Trans>Edit feedback</Trans>
					</Button>
				) : null}
			</div>

			{rating && open ? (
				<div className="bg-muted/50 flex flex-col gap-3 rounded-lg border p-3 text-sm">
					{rating === 'down' ? (
						<fieldset className="flex flex-col gap-1.5">
							<legend className="text-xs font-medium">
								<Trans>What went wrong?</Trans>
							</legend>
							{ASSISTANT_DOWN_REASONS.map((reason) => (
								<label key={reason} className="flex items-center gap-2 py-0.5">
									<Checkbox
										checked={reasons.includes(reason)}
										disabled={pending}
										onCheckedChange={(next) =>
											toggleReason(reason, Boolean(next))
										}
									/>
									{reasonLabels[reason]}
								</label>
							))}
						</fieldset>
					) : null}
					<div className="flex flex-col gap-1.5">
						<label htmlFor={noteId} className="text-xs font-medium">
							{rating === 'down' ? (
								<Trans>Anything else? (optional)</Trans>
							) : (
								<Trans>What was helpful? (optional)</Trans>
							)}
						</label>
						<Textarea
							id={noteId}
							value={note}
							maxLength={ASSISTANT_NOTE_MAX}
							disabled={pending}
							onChange={(event) => setNote(event.target.value)}
						/>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							size="sm"
							disabled={pending || (rating === 'down' && reasons.length === 0)}
							onClick={() => void send()}
						>
							{pending ? (
								<Trans>Sending…</Trans>
							) : failed ? (
								<Trans>Try again</Trans>
							) : (
								<Trans>Send feedback</Trans>
							)}
						</Button>
						{rating === 'down' && reasons.length === 0 ? (
							<span className="text-muted-foreground text-xs">
								<Trans>Choose at least one reason.</Trans>
							</span>
						) : null}
					</div>
				</div>
			) : null}

			{failed ? (
				<p role="alert" className="text-destructive text-xs">
					<Trans>
						Your feedback couldn't be saved. Your choices are kept: try again.
					</Trans>
				</p>
			) : null}
		</div>
	)
}
