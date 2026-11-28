import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { CALL_OUTCOMES } from '@repo/phone-agent'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { Icon } from '@repo/ui/icon'
import { Input } from '@repo/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@repo/ui/select'
import { Skeleton } from '@repo/ui/skeleton'
import { useEffect, useId, useState } from 'react'
import { z } from 'zod'
import { phoneCallsErrorMessage } from '#app/hooks/use-phone-calls.ts'
import {
	formatDateTime,
	formatPhone,
	OUTCOME_LABELS,
	outcomeVariant,
} from './call-data.ts'

type CallsClient = (path: string, init?: RequestInit) => Promise<unknown>

const hitSchema = z.object({
	id: z.string(),
	startedAt: z.string(),
	outcome: z.enum(CALL_OUTCOMES).nullable().catch(null),
	scopeId: z.string().nullable().catch(null),
	callerPhone: z.string().nullable().catch(null),
	customerName: z.string().nullable().catch(null),
	summary: z.string().nullable().catch(null),
	snippet: z.string().nullable().catch(null),
	turn: z.number().int().nullable().catch(null),
})
type Hit = z.infer<typeof hitSchema>

const searchResultSchema = z.object({
	hits: z.array(z.unknown()).transform((items) =>
		items.flatMap((item) => {
			const parsed = hitSchema.safeParse(item)
			return parsed.success ? [parsed.data] : []
		}),
	),
	nextCursor: z.string().nullable().catch(null),
})

export const learningSummarySchema = z.object({
	days: z.number().int(),
	answered: z.number().int().nonnegative(),
	resolvedWithoutStaff: z.number().int().nonnegative(),
	topUnanswered: z
		.array(
			z.object({
				question: z.string(),
				askedCount: z.number().int().positive(),
			}),
		)
		.catch([]),
})

/** The matched words in a snippet, marked for the eye. */
function Highlighted({ text, query }: { text: string; query: string }) {
	const at = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase())
	if (at < 0 || !query) return <>{text}</>
	return (
		<>
			{text.slice(0, at)}
			<mark className="bg-primary/15 text-foreground rounded-sm px-0.5">
				{text.slice(at, at + query.length)}
			</mark>
			{text.slice(at + query.length)}
		</>
	)
}

type Filters = {
	q: string
	from: string
	to: string
	outcome: string
	scopeId: string
}
const EMPTY: Filters = {
	q: '',
	from: '',
	to: '',
	outcome: 'all',
	scopeId: 'all',
}

/**
 * Search across what callers and the agent said (#200): the words, a date
 * range, the outcome and the place. Only calls still inside their retention are
 * searched; the region decides, this only asks.
 */
export function CallSearch({
	request,
	scopeNames,
	onOpenCall,
}: {
	request: CallsClient
	scopeNames: Record<string, string>
	onOpenCall: (callId: string) => void
}) {
	const { _, i18n } = useLingui()
	const fieldId = useId()
	const [draft, setDraft] = useState<Filters>(EMPTY)
	// The filters of the search that is on screen.
	const [applied, setApplied] = useState<Filters | null>(null)
	const [hits, setHits] = useState<Hit[]>([])
	const [nextCursor, setNextCursor] = useState<string | null>(null)
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string | null>(null)

	const queryOf = (filters: Filters, cursor?: string) => {
		const params = new URLSearchParams({ q: filters.q.trim(), limit: '20' })
		if (filters.from) params.set('from', filters.from)
		if (filters.to) params.set('to', filters.to)
		if (filters.outcome !== 'all') params.set('outcome', filters.outcome)
		if (filters.scopeId !== 'all') params.set('scopeId', filters.scopeId)
		if (cursor) params.set('cursor', cursor)
		return `/search?${params}`
	}

	const run = async (filters: Filters, cursor?: string) => {
		setLoading(true)
		setError(null)
		try {
			const result = searchResultSchema.parse(
				await request(queryOf(filters, cursor)),
			)
			setHits((current) =>
				cursor
					? [
							...current,
							...result.hits.filter(
								(hit) => !current.some((entry) => entry.id === hit.id),
							),
						]
					: result.hits,
			)
			setNextCursor(result.nextCursor)
			if (!cursor) setApplied(filters)
		} catch (cause) {
			setError(
				phoneCallsErrorMessage(
					cause,
					_(msg`Unable to search calls. Try again.`),
				),
			)
		} finally {
			setLoading(false)
		}
	}

	const canSearch = draft.q.trim().length >= 2 && !loading
	const outcomeItems = [
		{ value: 'all', label: _(msg`Any outcome`) },
		...CALL_OUTCOMES.map((outcome) => ({
			value: outcome,
			label: _(OUTCOME_LABELS[outcome]),
		})),
	]
	const scopeItems = [
		{ value: 'all', label: _(msg`All locations`) },
		...Object.entries(scopeNames).map(([value, label]) => ({ value, label })),
	]

	return (
		<div className="flex flex-col gap-4">
			<form
				className="flex flex-col gap-3"
				role="search"
				onSubmit={(event) => {
					event.preventDefault()
					if (canSearch) void run(draft)
				}}
			>
				<div className="flex gap-2">
					<Input
						type="search"
						aria-label={_(msg`Search what was said`)}
						placeholder={_(msg`Search what was said, e.g. gluten, catering`)}
						value={draft.q}
						maxLength={80}
						onChange={(event) =>
							setDraft((current) => ({ ...current, q: event.target.value }))
						}
					/>
					<Button type="submit" disabled={!canSearch}>
						<Icon name="search" />
						<Trans>Search</Trans>
					</Button>
				</div>
				<div className="flex flex-wrap items-end gap-3">
					<div className="flex flex-col gap-1">
						<label htmlFor={`${fieldId}-from`} className="text-xs font-medium">
							<Trans>From</Trans>
						</label>
						<Input
							id={`${fieldId}-from`}
							type="date"
							className="w-40"
							value={draft.from}
							max={draft.to || undefined}
							onChange={(event) =>
								setDraft((current) => ({
									...current,
									from: event.target.value,
								}))
							}
						/>
					</div>
					<div className="flex flex-col gap-1">
						<label htmlFor={`${fieldId}-to`} className="text-xs font-medium">
							<Trans>To</Trans>
						</label>
						<Input
							id={`${fieldId}-to`}
							type="date"
							className="w-40"
							value={draft.to}
							min={draft.from || undefined}
							onChange={(event) =>
								setDraft((current) => ({ ...current, to: event.target.value }))
							}
						/>
					</div>
					<Select
						items={outcomeItems}
						value={draft.outcome}
						onValueChange={(value) => {
							if (value)
								setDraft((current) => ({ ...current, outcome: String(value) }))
						}}
					>
						<SelectTrigger
							className="w-44"
							aria-label={_(msg`Filter by outcome`)}
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{outcomeItems.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{Object.keys(scopeNames).length > 1 ? (
						<Select
							items={scopeItems}
							value={draft.scopeId}
							onValueChange={(value) => {
								if (value)
									setDraft((current) => ({
										...current,
										scopeId: String(value),
									}))
							}}
						>
							<SelectTrigger
								className="w-44"
								aria-label={_(msg`Filter by location`)}
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{scopeItems.map((item) => (
									<SelectItem key={item.value} value={item.value}>
										{item.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					) : null}
				</div>
				<p className="text-muted-foreground text-xs">
					<Trans>
						Searches calls whose transcripts are still kept. Older calls are not
						searched.
					</Trans>
				</p>
			</form>

			{error ? (
				<p role="alert" className="text-destructive text-sm">
					{error}
				</p>
			) : null}

			{loading && hits.length === 0 ? (
				<div
					className="flex flex-col gap-3"
					role="status"
					aria-label={_(msg`Searching`)}
				>
					{[0, 1, 2].map((key) => (
						<Skeleton key={key} className="h-14 w-full" />
					))}
				</div>
			) : applied && hits.length === 0 && !error ? (
				<p className="text-muted-foreground text-sm">
					<Trans>No calls match that search.</Trans>
				</p>
			) : hits.length ? (
				<div className="flex flex-col gap-3">
					<ul className="bg-card divide-y overflow-hidden rounded-xl border">
						{hits.map((hit) => (
							<li key={hit.id}>
								<button
									type="button"
									className="hover:bg-muted/60 focus-visible:ring-ring flex w-full flex-col gap-1 px-4 py-2.5 text-start transition-colors focus-visible:ring-2 focus-visible:outline-none focus-visible:ring-inset"
									onClick={() => onOpenCall(hit.id)}
								>
									<div className="flex flex-wrap items-center gap-x-2 gap-y-1">
										<span className="text-sm font-medium">
											{hit.customerName ||
												formatPhone(hit.callerPhone) ||
												_(msg`Unknown caller`)}
										</span>
										{hit.outcome ? (
											<Badge variant={outcomeVariant(hit.outcome)}>
												{_(OUTCOME_LABELS[hit.outcome])}
											</Badge>
										) : null}
										{hit.scopeId && scopeNames[hit.scopeId] ? (
											<span className="text-muted-foreground text-xs">
												{scopeNames[hit.scopeId]}
											</span>
										) : null}
										<time
											className="text-muted-foreground ms-auto text-xs"
											dateTime={hit.startedAt}
										>
											{formatDateTime(hit.startedAt, i18n.locale)}
										</time>
									</div>
									{hit.snippet && applied ? (
										<p className="text-muted-foreground text-[13px]">
											<Highlighted
												text={hit.snippet}
												query={applied.q.trim()}
											/>
										</p>
									) : null}
								</button>
							</li>
						))}
					</ul>
					{nextCursor && applied ? (
						<Button
							variant="outline"
							className="self-center"
							disabled={loading}
							onClick={() => void run(applied, nextCursor)}
						>
							{loading ? <Trans>Loading…</Trans> : <Trans>Load more</Trans>}
						</Button>
					) : null}
				</div>
			) : null}
		</div>
	)
}

/**
 * The week in three numbers (#200): calls answered, resolved without staff and
 * the questions callers asked most that the agent has no answer for. Hidden
 * when it cannot be read.
 */
export function LearningSummaryCard({ request }: { request: CallsClient }) {
	const { _ } = useLingui()
	const [summary, setSummary] = useState<z.infer<
		typeof learningSummarySchema
	> | null>(null)
	useEffect(() => {
		const controller = new AbortController()
		void request('/learning-summary?days=7', { signal: controller.signal })
			.then((payload) => {
				const parsed = learningSummarySchema.safeParse(payload)
				if (!controller.signal.aborted && parsed.success) {
					setSummary(parsed.data)
				}
			})
			.catch(() => {
				/* The card is a convenience: a failure shows nothing. */
			})
		return () => controller.abort()
	}, [request])
	if (!summary) return null
	return (
		<section
			aria-label={_(msg`This week`)}
			className="bg-card flex flex-col gap-3 rounded-xl border px-4 py-3"
		>
			<h2 className="text-muted-foreground text-xs font-medium">
				<Trans>Last 7 days</Trans>
			</h2>
			<dl className="grid grid-cols-2 gap-4 sm:max-w-md">
				<div className="flex flex-col gap-0.5">
					<dt className="text-muted-foreground text-xs">
						<Trans>Calls answered</Trans>
					</dt>
					<dd className="text-xl font-semibold tabular-nums">
						{summary.answered}
					</dd>
				</div>
				<div className="flex flex-col gap-0.5">
					<dt className="text-muted-foreground text-xs">
						<Trans>Resolved without staff</Trans>
					</dt>
					<dd className="text-xl font-semibold tabular-nums">
						{summary.resolvedWithoutStaff}
					</dd>
				</div>
			</dl>
			{summary.topUnanswered.length ? (
				<div className="flex flex-col gap-1">
					<span className="text-xs font-medium">
						<Trans>Questions callers asked that need an answer</Trans>
					</span>
					<ul className="text-sm">
						{summary.topUnanswered.map((entry) => (
							<li key={entry.question} className="flex justify-between gap-3">
								<span>{entry.question}</span>
								<span className="text-muted-foreground tabular-nums">
									{entry.askedCount}
								</span>
							</li>
						))}
					</ul>
				</div>
			) : null}
		</section>
	)
}
