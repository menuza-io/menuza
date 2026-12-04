import { msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	checkBroadcast,
	type BroadcastProblem,
} from '@repo/common/broadcast-checks'
import { parseEmailBlocks, type EmailBlock } from '@repo/common/email-blocks'
import { cn } from '@repo/ui'
import { Button } from '@repo/ui/button'
import { Input } from '@repo/ui/input'
import { Label } from '@repo/ui/label'
import { Textarea } from '@repo/ui/textarea'
import { Icon } from '@repo/ui/icon'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { BroadcastCheckDialog } from './broadcast-check-dialog.tsx'
import { useCampaignLabels } from '../i18n/campaign-labels.ts'
import { type CampaignChannel } from '../types/campaign.ts'

export interface CampaignFormProps {
	error?: string | null
	isSubmitting?: boolean
	cancelTo?: string
	showSmsProBadge?: boolean
	audienceField?: ReactNode
	/** Replaces the message textarea when the email channel is selected. */
	emailDesigner?: ReactNode
	submitLabel?: string
	submittingLabel?: string
	/** Prefills the form, for editing a saved broadcast. */
	defaults?: {
		name?: string
		channel?: CampaignChannel
		subject?: string | null
		content?: string
	}
	/** The channel cannot change (editing a saved broadcast). */
	lockChannel?: boolean
	/** Rendered before the main submit button, e.g. a second submit. */
	secondaryAction?: ReactNode
	/**
	 * Check the message when the main button is pressed and show what is wrong
	 * before it posts (default on). A submit button with an `intent` (save
	 * draft, preview) is never checked.
	 */
	checkBeforeSend?: boolean
	/** Offer "Send a test" (email only): posts `intent=test_send`. */
	canTestSend?: boolean
	/** What the last test send said. */
	testResult?: { ok: boolean; message: string } | null
}

export function CampaignForm({
	error,
	isSubmitting = false,
	cancelTo,
	showSmsProBadge = true,
	audienceField,
	emailDesigner,
	submitLabel,
	submittingLabel,
	defaults,
	lockChannel = false,
	secondaryAction,
	checkBeforeSend = true,
	canTestSend = false,
	testResult,
}: CampaignFormProps) {
	const { _ } = useLingui()
	const { channelLabel } = useCampaignLabels()
	const [channel, setChannel] = useState<CampaignChannel>(
		defaults?.channel ?? 'email',
	)
	const [smsContent, setSmsContent] = useState(
		defaults?.channel === 'sms' ? (defaults.content ?? '') : '',
	)
	const [emailContent, setEmailContent] = useState(
		defaults?.channel === 'email' ? (defaults.content ?? '') : '',
	)

	const rootRef = useRef<HTMLDivElement>(null)
	const bypassRef = useRef(false)
	const submitRef = useRef<HTMLButtonElement>(null)
	const [problems, setProblems] = useState<BroadcastProblem[]>([])
	const [checkedBlocks, setCheckedBlocks] = useState<EmailBlock[]>([])
	const [checkOpen, setCheckOpen] = useState(false)

	useEffect(() => {
		const form = rootRef.current?.closest('form')
		if (!form || !checkBeforeSend) return
		const onSubmit = (event: SubmitEvent) => {
			if (bypassRef.current) {
				bypassRef.current = false
				return
			}
			const submitter = event.submitter as HTMLButtonElement | null
			if (submitter?.name === 'intent') return
			const data = new FormData(form)
			const field = (name: string) => {
				const value = data.get(name)
				return typeof value === 'string' ? value : ''
			}
			const formChannel = field('channel') === 'sms' ? 'sms' : 'email'
			let blocks: EmailBlock[] = []
			const raw = field('blocks')
			if (formChannel === 'email' && raw) {
				blocks = parseEmailBlocks(raw)
			}
			const found = checkBroadcast({
				channel: formChannel,
				subject: field('subject'),
				content: field('content'),
				blocks,
				hasOffer: false,
				usesCouponTag: false,
				audienceCount: null,
			})
			if (found.length === 0) return
			event.preventDefault()
			setProblems(found)
			setCheckedBlocks(blocks)
			setCheckOpen(true)
		}
		form.addEventListener('submit', onSubmit)
		return () => form.removeEventListener('submit', onSubmit)
	}, [checkBeforeSend])

	const channels: Array<{
		value: CampaignChannel
		icon: 'mail' | 'smartphone'
	}> = [
		{ value: 'email', icon: 'mail' },
		{ value: 'sms', icon: 'smartphone' },
	]

	const resolvedSubmitLabel = submitLabel ?? _(msg`Send now`)
	const resolvedSubmittingLabel = submittingLabel ?? _(msg`Sending...`)

	return (
		<div ref={rootRef} className="space-y-6">
			{/* The first submit button in the form is the one Enter presses. It
			    is this hidden one, which posts the main action (no intent), so the
			    visible Save draft and Send a test buttons can keep their natural
			    tab order. */}
			<button
				type="submit"
				hidden
				tabIndex={-1}
				aria-hidden="true"
				disabled={isSubmitting}
			/>
			<BroadcastCheckDialog
				open={checkOpen}
				onOpenChange={setCheckOpen}
				problems={problems}
				blocks={checkedBlocks}
				onSendAnyway={() => {
					setCheckOpen(false)
					bypassRef.current = true
					rootRef.current
						?.closest('form')
						?.requestSubmit(submitRef.current ?? undefined)
				}}
			/>
			{error ? <p className="text-destructive text-sm">{error}</p> : null}
			{testResult ? (
				<p
					role="status"
					className={
						testResult.ok ? 'text-success text-sm' : 'text-destructive text-sm'
					}
				>
					{testResult.message}
				</p>
			) : null}

			<div className="space-y-2">
				<Label>{_(msg`Channel`)}</Label>
				<input type="hidden" name="channel" value={channel} />
				<div className="inline-flex rounded-lg border p-1">
					{channels.map((option) => (
						<button
							key={option.value}
							type="button"
							disabled={lockChannel && option.value !== channel}
							onClick={() => setChannel(option.value)}
							className={cn(
								'flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
								channel === option.value
									? 'bg-muted text-foreground'
									: 'text-muted-foreground hover:text-foreground',
							)}
						>
							<Icon name={option.icon} className="size-4" />
							<span>{channelLabel(option.value)}</span>
							{showSmsProBadge && option.value === 'sms' ? (
								<span className="text-muted-foreground text-[10px] font-normal tracking-wide uppercase">
									{_(msg`Pro`)}
								</span>
							) : null}
						</button>
					))}
				</div>
			</div>

			<div className="space-y-5 rounded-lg border p-5">
				{audienceField}

				<div className="space-y-2">
					<Label htmlFor="name">{_(msg`Campaign name`)}</Label>
					<Input
						id="name"
						name="name"
						defaultValue={defaults?.name}
						placeholder={_(msg`Summer promo`)}
						required
					/>
				</div>

				{channel === 'email' ? (
					<div className="space-y-2">
						<Label htmlFor="subject">{_(msg`Subject`)}</Label>
						<Input
							id="subject"
							name="subject"
							defaultValue={defaults?.subject ?? undefined}
							placeholder={_(msg`Check out our new summer menu`)}
							required
						/>
					</div>
				) : null}

				{channel === 'email' && emailDesigner ? (
					<div className="space-y-2">
						<Label>{_(msg`Email design`)}</Label>
						{emailDesigner}
					</div>
				) : (
					<div className="space-y-2">
						<div className="flex items-center justify-between gap-4">
							<Label htmlFor="content">{_(msg`Message`)}</Label>
							{channel === 'sms' ? (
								<span className="text-muted-foreground text-xs">
									{smsContent.length} / 1600
								</span>
							) : (
								<span className="text-muted-foreground text-xs">
									{'{{name}}'} {_(msg`supported`)}
								</span>
							)}
						</div>
						{channel === 'sms' ? (
							<Textarea
								id="content"
								name="content"
								value={smsContent}
								onChange={(e) => setSmsContent(e.target.value.slice(0, 1600))}
								maxLength={1600}
								placeholder={_(msg`Write your text message`)}
								className="min-h-45 resize-y"
								required
							/>
						) : (
							<Textarea
								id="content"
								name="content"
								value={emailContent}
								onChange={(e) => setEmailContent(e.target.value)}
								placeholder={_(
									msg`Write your email. Use {{name}} to personalize.`,
								)}
								className="min-h-45 resize-y"
								required
							/>
						)}
					</div>
				)}
			</div>

			<div className="flex items-center justify-between gap-3">
				{cancelTo ? (
					<Button
						type="button"
						variant="ghost"
						render={<Link to={cancelTo} />}
						disabled={isSubmitting}
					>
						{_(msg`Cancel`)}
					</Button>
				) : (
					<span />
				)}
				<div className="flex items-center gap-2">
					{secondaryAction}
					{canTestSend && channel === 'email' ? (
						<Button
							type="submit"
							name="intent"
							value="test_send"
							variant="outline"
							disabled={isSubmitting}
						>
							{_(msg`Send a test`)}
						</Button>
					) : null}
					<Button
						ref={submitRef}
						type="submit"
						disabled={isSubmitting}
						className="gap-2"
					>
						{isSubmitting ? (
							<>
								<Icon name="loader" className="size-4 animate-spin" />
								{resolvedSubmittingLabel}
							</>
						) : (
							<>
								<Icon name="send" className="size-4" />
								{resolvedSubmitLabel}
							</>
						)}
					</Button>
				</div>
			</div>
		</div>
	)
}
