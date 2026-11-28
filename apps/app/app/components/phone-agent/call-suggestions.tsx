import { type MessageDescriptor } from '@lingui/core'
import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	FAQ_ANSWER_MAX,
	FAQ_QUESTION_MAX,
	FaqSuggestionPayloadSchema,
	RuleSuggestionPayloadSchema,
	TermSuggestionPayloadSchema,
	TRAINING_RULE_PRIORITIES,
	type SuggestionKind,
	type SuggestionView,
	suggestionViewSchema,
} from '@repo/phone-agent'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { Card, CardContent } from '@repo/ui/card'
import { Icon } from '@repo/ui/icon'
import { Input } from '@repo/ui/input'
import { Label } from '@repo/ui/label'
import { Skeleton } from '@repo/ui/skeleton'
import { Textarea } from '@repo/ui/textarea'
import { useCallback, useEffect, useId, useState } from 'react'
import { Link, useFetcher, useRevalidator } from 'react-router'
import { z } from 'zod'
import {
	phoneCallsErrorMessage,
	usePhoneCallsClient,
} from '#app/hooks/use-phone-calls.ts'
import { formatDateTime } from './call-data.ts'

const listSchema = z.object({
	suggestions: z.array(z.unknown()).transform((items) =>
		items.flatMap((item) => {
			const parsed = suggestionViewSchema.safeParse(item)
			return parsed.success ? [parsed.data] : []
		}),
	),
})

type ApplyResult =
	| { ok: true }
	| { ok: false; error?: string; fieldErrors?: Record<string, string> }

/** Fields of the suggestion the operator can edit before approving. */
type Draft = Record<string, string>

function draftOf(suggestion: SuggestionView): Draft {
	const payload = suggestion.payload
	const text = (key: string) =>
		typeof payload[key] === 'string' ? (payload[key] as string) : ''
	switch (suggestion.kind) {
		case 'faq':
			return { question: text('question'), answer: text('answer') }
		case 'term':
			return { term: text('term'), sayAs: text('sayAs') }
		case 'rule':
			return {
				title: text('title'),
				description: text('description'),
				priority: text('priority') || 'medium',
				category: text('category') || 'escalation',
			}
	}
}

/** The payload to approve: the draft's own fields with the operator's edits. */
function payloadOf(suggestion: SuggestionView, draft: Draft) {
	const asked =
		typeof suggestion.payload.askedCount === 'number'
			? suggestion.payload.askedCount
			: 1
	switch (suggestion.kind) {
		case 'faq':
			return FaqSuggestionPayloadSchema.safeParse({
				question: draft.question,
				answer: draft.answer,
				askedCount: asked,
			})
		case 'term':
			return TermSuggestionPayloadSchema.safeParse({
				term: draft.term,
				sayAs: draft.sayAs,
				askedCount: asked,
			})
		case 'rule':
			return RuleSuggestionPayloadSchema.safeParse({
				category: draft.category,
				title: draft.title,
				description: draft.description,
				priority: draft.priority,
			})
	}
}

/**
 * "Suggestions from your calls" (#200): proposed additions to what the agent
 * knows, each with the calls it came from. Nothing changes until someone with
 * the phone agent edit permission approves, edits or rejects one. The text was
 * drafted in the region from calls with caller numbers and names removed.
 */
export function CallSuggestionsSection({
	orgSlug,
	canEdit,
}: {
	orgSlug: string
	canEdit: boolean
}) {
	const { _ } = useLingui()
	const request = usePhoneCallsClient(orgSlug)
	const [items, setItems] = useState<SuggestionView[] | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [revision, setRevision] = useState(0)

	useEffect(() => {
		const controller = new AbortController()
		setError(null)
		void request('/suggestions', { signal: controller.signal })
			.then((payload) => {
				if (!controller.signal.aborted) {
					setItems(listSchema.parse(payload).suggestions)
				}
			})
			.catch((cause: unknown) => {
				if (!controller.signal.aborted) {
					setError(
						phoneCallsErrorMessage(
							cause,
							_(msg`Unable to load suggestions. Try again.`),
						),
					)
				}
			})
		return () => controller.abort()
	}, [request, revision, _])

	const decided = useCallback((id: string) => {
		setItems((current) =>
			current ? current.filter((entry) => entry.id !== id) : current,
		)
	}, [])

	return (
		<div className="flex flex-col gap-3">
			{error ? (
				<div
					role="alert"
					className="flex flex-col items-start gap-3 rounded-lg border p-4"
				>
					<p className="text-destructive text-sm">{error}</p>
					<Button
						variant="outline"
						size="sm"
						onClick={() => setRevision((value) => value + 1)}
					>
						<Icon name="refresh-cw" />
						<Trans>Try again</Trans>
					</Button>
				</div>
			) : items === null ? (
				<div
					className="flex flex-col gap-3"
					role="status"
					aria-label={_(msg`Loading suggestions`)}
				>
					<Skeleton className="h-28 w-full" />
				</div>
			) : items.length === 0 ? (
				<Card>
					<CardContent>
						<p className="text-muted-foreground text-sm">
							<Trans>
								No suggestions right now. Each week the questions callers keep
								asking, and the calls your team marked for improvement, turn
								into suggestions here.
							</Trans>
						</p>
					</CardContent>
				</Card>
			) : (
				items.map((suggestion) => (
					<SuggestionCard
						key={suggestion.id}
						suggestion={suggestion}
						orgSlug={orgSlug}
						canEdit={canEdit}
						request={request}
						onDecided={decided}
					/>
				))
			)}
		</div>
	)
}

const KIND_LABELS: Record<SuggestionKind, MessageDescriptor> = {
	faq: msg`New question and answer`,
	term: msg`Word to listen for`,
	rule: msg`Training rule`,
}

function SuggestionCard({
	suggestion,
	orgSlug,
	canEdit,
	request,
	onDecided,
}: {
	suggestion: SuggestionView
	orgSlug: string
	canEdit: boolean
	request: (path: string, init?: RequestInit) => Promise<unknown>
	onDecided: (id: string) => void
}) {
	const { _, i18n } = useLingui()
	const fieldId = useId()
	const applier = useFetcher<ApplyResult>()
	const revalidator = useRevalidator()
	const [draft, setDraft] = useState<Draft>(() => draftOf(suggestion))
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const asked =
		typeof suggestion.payload.askedCount === 'number'
			? suggestion.payload.askedCount
			: null

	const decide = useCallback(
		async (status: 'approved' | 'rejected', edited?: unknown) => {
			try {
				await request(`/suggestions/${encodeURIComponent(suggestion.id)}`, {
					method: 'PATCH',
					body: JSON.stringify(
						status === 'approved' && edited
							? { status, edited: { kind: suggestion.kind, payload: edited } }
							: { status },
					),
				})
				onDecided(suggestion.id)
				if (status === 'approved') void revalidator.revalidate()
			} catch (cause) {
				setError(
					phoneCallsErrorMessage(
						cause,
						_(msg`Could not save your decision. Try again.`),
					),
				)
			} finally {
				setPending(false)
			}
		},
		[_, onDecided, request, revalidator, suggestion.id, suggestion.kind],
	)

	// Once the knowledge action has applied it, record the decision.
	const [applying, setApplying] = useState<unknown>(null)
	useEffect(() => {
		if (applier.state !== 'idle' || !applier.data || !applying) return
		const edited = applying
		setApplying(null)
		if (applier.data.ok) {
			void decide('approved', edited)
		} else {
			setPending(false)
			const first = applier.data.fieldErrors
				? Object.values(applier.data.fieldErrors)[0]
				: undefined
			setError(
				first === 'required'
					? _(msg`Write an answer before approving.`)
					: applier.data.error === 'rule_limit'
						? _(msg`You have reached the limit of training rules.`)
						: _(msg`That couldn't be added to your agent. Check the text.`),
			)
		}
	}, [applier.state, applier.data, applying, decide, _])

	const approve = () => {
		const parsed = payloadOf(suggestion, draft)
		if (!parsed.success) {
			setError(_(msg`Check the highlighted fields.`))
			return
		}
		setError(null)
		setPending(true)
		setApplying(parsed.data)
		void applier.submit(
			{
				intent: 'apply-suggestion',
				suggestionId: suggestion.id,
				suggestion: { kind: suggestion.kind, payload: parsed.data },
			},
			{ method: 'POST', encType: 'application/json' },
		)
	}

	const reject = () => {
		setError(null)
		setPending(true)
		void decide('rejected')
	}

	const set = (key: string, value: string) =>
		setDraft((current) => ({ ...current, [key]: value }))
	const disabled = !canEdit || pending

	return (
		<Card>
			<CardContent className="flex flex-col gap-4">
				<div className="flex flex-wrap items-center gap-2">
					<Badge variant="secondary">{_(KIND_LABELS[suggestion.kind])}</Badge>
					{asked && asked > 1 ? (
						<span className="text-muted-foreground text-xs">
							<Trans>Asked {asked} times</Trans>
						</span>
					) : null}
				</div>

				{suggestion.kind === 'faq' ? (
					<div className="flex flex-col gap-3">
						<div className="flex flex-col gap-1.5">
							<Label htmlFor={`${fieldId}-q`}>
								<Trans>Question</Trans>
							</Label>
							<Input
								id={`${fieldId}-q`}
								value={draft.question ?? ''}
								maxLength={FAQ_QUESTION_MAX}
								disabled={disabled}
								onChange={(event) => set('question', event.target.value)}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor={`${fieldId}-a`}>
								<Trans>Answer</Trans>
							</Label>
							<Textarea
								id={`${fieldId}-a`}
								value={draft.answer ?? ''}
								maxLength={FAQ_ANSWER_MAX}
								disabled={disabled}
								onChange={(event) => set('answer', event.target.value)}
							/>
							{!draft.answer?.trim() ? (
								<p className="text-muted-foreground text-xs">
									<Trans>
										The calls don't say what the answer is. Write it before you
										approve.
									</Trans>
								</p>
							) : null}
						</div>
					</div>
				) : null}

				{suggestion.kind === 'term' ? (
					<div className="flex flex-col gap-3 sm:flex-row">
						<div className="flex flex-1 flex-col gap-1.5">
							<Label htmlFor={`${fieldId}-t`}>
								<Trans>Word</Trans>
							</Label>
							<Input
								id={`${fieldId}-t`}
								value={draft.term ?? ''}
								maxLength={60}
								disabled={disabled}
								onChange={(event) => set('term', event.target.value)}
							/>
						</div>
						<div className="flex flex-1 flex-col gap-1.5">
							<Label htmlFor={`${fieldId}-s`}>
								<Trans>Say it as (optional)</Trans>
							</Label>
							<Input
								id={`${fieldId}-s`}
								value={draft.sayAs ?? ''}
								maxLength={120}
								disabled={disabled}
								onChange={(event) => set('sayAs', event.target.value)}
							/>
						</div>
					</div>
				) : null}

				{suggestion.kind === 'rule' ? (
					<div className="flex flex-col gap-3">
						<div className="flex flex-col gap-1.5">
							<Label htmlFor={`${fieldId}-rt`}>
								<Trans>Title</Trans>
							</Label>
							<Input
								id={`${fieldId}-rt`}
								value={draft.title ?? ''}
								maxLength={120}
								disabled={disabled}
								onChange={(event) => set('title', event.target.value)}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor={`${fieldId}-rd`}>
								<Trans>What the agent should do</Trans>
							</Label>
							<Textarea
								id={`${fieldId}-rd`}
								value={draft.description ?? ''}
								maxLength={1000}
								disabled={disabled}
								onChange={(event) => set('description', event.target.value)}
							/>
						</div>
						<div className="flex flex-wrap items-center gap-2">
							<span className="text-xs font-medium">
								<Trans>Priority</Trans>
							</span>
							{TRAINING_RULE_PRIORITIES.map((priority) => (
								<Button
									key={priority}
									type="button"
									size="sm"
									variant={
										draft.priority === priority ? 'secondary' : 'outline'
									}
									aria-pressed={draft.priority === priority}
									disabled={disabled}
									onClick={() => set('priority', priority)}
								>
									{priority === 'high' ? (
										<Trans>High</Trans>
									) : priority === 'medium' ? (
										<Trans>Medium</Trans>
									) : (
										<Trans>Low</Trans>
									)}
								</Button>
							))}
						</div>
					</div>
				) : null}

				{suggestion.sourceCalls.length ? (
					<div className="flex flex-col gap-1.5">
						<span className="text-xs font-medium">
							<Trans>From these calls</Trans>
						</span>
						<ul className="flex flex-wrap gap-2">
							{suggestion.sourceCalls.map((call) => (
								<li key={call.id}>
									<Button
										variant="outline"
										size="sm"
										render={
											<Link
												to={`/${orgSlug}/phone-agent/calls?call=${encodeURIComponent(call.id)}`}
											/>
										}
									>
										<Icon name="phone" />
										{call.startedAt
											? formatDateTime(call.startedAt, i18n.locale)
											: _(msg`Call`)}
									</Button>
								</li>
							))}
						</ul>
					</div>
				) : null}

				{error ? (
					<p role="alert" className="text-destructive text-sm">
						{error}
					</p>
				) : null}

				{canEdit ? (
					<div className="flex flex-wrap items-center gap-2">
						<Button type="button" disabled={pending} onClick={approve}>
							<Icon name="check" />
							<Trans>Approve</Trans>
						</Button>
						<Button
							type="button"
							variant="outline"
							disabled={pending}
							onClick={reject}
						>
							<Trans>Reject</Trans>
						</Button>
						<span className="text-muted-foreground text-xs">
							<Trans>Nothing changes until you approve.</Trans>
						</span>
					</div>
				) : (
					<p className="text-muted-foreground text-xs">
						<Trans>Ask an administrator to approve suggestions.</Trans>
					</p>
				)}
			</CardContent>
		</Card>
	)
}
