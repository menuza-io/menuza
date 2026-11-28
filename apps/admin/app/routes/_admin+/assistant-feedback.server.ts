import { requireUserWithPermission } from '@repo/auth'
import {
	ASSISTANT_DOWN_REASONS,
	ASSISTANT_FEEDBACK_PERMISSION,
	ASSISTANT_RATINGS,
	type AssistantDownReason,
	type AssistantRating,
	helpfulRateByTool,
	maskGuestDetails,
	type ToolHelpfulRate,
} from '@repo/common/assistant-feedback'
import {
	and,
	AssistantFeedback,
	db,
	desc,
	eq,
	gte,
	Organization,
	sql,
	User,
} from '@repo/database'
import { type LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'

/**
 * Admin, Assistant feedback (#321): the thumbs members gave AI assistant
 * answers, with reasons, the tools that ran and a link to the rated exchange.
 * Conversations hold restaurant data, so the whole view needs
 * `read:assistant_feedback:any` (organization content), and what was saved is
 * masked a second time on the way out: emails, phone numbers and any guest value
 * the chat saw in a tool result are hidden even if an older row kept one.
 */

const LIST_LIMIT = 100
const WEEK_MS = 7 * 86_400_000
const DAY_MS = 86_400_000
/** Rows read for the weekly figure: enough for any week, bounded for the Worker. */
const WEEKLY_ROW_CAP = 20_000
const EXCERPT_ON_LIST = 220

const filtersSchema = z.object({
	rating: z.enum(ASSISTANT_RATINGS).optional().catch(undefined),
	reason: z.enum(ASSISTANT_DOWN_REASONS).optional().catch(undefined),
	tool: z
		.string()
		.trim()
		.regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,59}$/)
		.optional()
		.catch(undefined),
	days: z.coerce.number().int().min(1).max(365).catch(30),
})
export type FeedbackFilters = z.infer<typeof filtersSchema>

export type FeedbackRow = {
	id: string
	createdAt: string
	organizationId: string
	organizationName: string
	memberName: string | null
	rating: AssistantRating
	reasons: AssistantDownReason[]
	tools: string[]
	note: string | null
	question: string
	answer: string
	conversationId: string
}

type Columns = {
	id: string
	createdAt: Date
	organizationId: string
	organizationName: string
	memberName: string | null
	conversationId: string
	rating: string
	reasons: string[]
	toolsUsed: string[]
	note: string | null
	question: string
	answer: string
}

const columns = {
	id: AssistantFeedback.id,
	createdAt: AssistantFeedback.createdAt,
	organizationId: AssistantFeedback.organizationId,
	organizationName: Organization.name,
	memberName: User.name,
	conversationId: AssistantFeedback.conversationId,
	rating: AssistantFeedback.rating,
	reasons: AssistantFeedback.reasons,
	toolsUsed: AssistantFeedback.toolsUsed,
	note: AssistantFeedback.note,
	question: AssistantFeedback.question,
	answer: AssistantFeedback.answer,
}

const isRating = (value: string): value is AssistantRating =>
	(ASSISTANT_RATINGS as readonly string[]).includes(value)
const isReason = (value: string): value is AssistantDownReason =>
	(ASSISTANT_DOWN_REASONS as readonly string[]).includes(value)

/** A row as Admin shows it: masked again, never the stored text as it was. */
export function presentFeedback(
	row: Columns,
	excerptMax?: number,
): FeedbackRow {
	const mask = (value: string) => {
		const masked = maskGuestDetails(value)
		return excerptMax && masked.length > excerptMax
			? `${masked.slice(0, excerptMax)}…`
			: masked
	}
	return {
		id: row.id,
		createdAt: row.createdAt.toISOString(),
		organizationId: row.organizationId,
		organizationName: row.organizationName,
		memberName: row.memberName,
		rating: isRating(row.rating) ? row.rating : 'down',
		reasons: row.reasons.filter(isReason),
		tools: row.toolsUsed,
		note: row.note ? mask(row.note) : null,
		question: mask(row.question),
		answer: mask(row.answer),
		conversationId: row.conversationId,
	}
}

function from() {
	return db
		.select(columns)
		.from(AssistantFeedback)
		.innerJoin(
			Organization,
			eq(Organization.id, AssistantFeedback.organizationId),
		)
		.leftJoin(User, eq(User.id, AssistantFeedback.userId))
}

export async function listAssistantFeedback(
	filters: FeedbackFilters,
	now = Date.now(),
): Promise<FeedbackRow[]> {
	const rows = await from()
		.where(
			and(
				gte(AssistantFeedback.createdAt, new Date(now - filters.days * DAY_MS)),
				filters.rating
					? eq(AssistantFeedback.rating, filters.rating)
					: undefined,
				filters.reason
					? sql`exists (select 1 from json_each(${AssistantFeedback.reasons}) where json_each.value = ${filters.reason})`
					: undefined,
				filters.tool
					? sql`exists (select 1 from json_each(${AssistantFeedback.toolsUsed}) where json_each.value = ${filters.tool})`
					: undefined,
			),
		)
		.orderBy(desc(AssistantFeedback.createdAt), desc(AssistantFeedback.id))
		.limit(LIST_LIMIT)
	return rows.map((row) => presentFeedback(row, EXCERPT_ON_LIST))
}

/** The helpful rate per tool over the last seven days (thumbs up over rated answers). */
export async function weeklyHelpfulRates(
	now = Date.now(),
): Promise<ToolHelpfulRate[]> {
	const rows = await db
		.select({
			rating: AssistantFeedback.rating,
			toolsUsed: AssistantFeedback.toolsUsed,
		})
		.from(AssistantFeedback)
		.where(gte(AssistantFeedback.createdAt, new Date(now - WEEK_MS)))
		.limit(WEEKLY_ROW_CAP)
	return helpfulRateByTool(
		rows.flatMap((row) =>
			isRating(row.rating)
				? [{ rating: row.rating, tools: row.toolsUsed }]
				: [],
		),
	)
}

/** Every tool that appears in the feedback, for the filter. */
export async function feedbackTools(): Promise<string[]> {
	const rows = await db
		.select({ toolsUsed: AssistantFeedback.toolsUsed })
		.from(AssistantFeedback)
		.groupBy(AssistantFeedback.toolsUsed)
		.limit(500)
	return [...new Set(rows.flatMap((row) => row.toolsUsed))].sort()
}

export async function loadFeedbackDetail(id: string) {
	const [row] = await from().where(eq(AssistantFeedback.id, id)).limit(1)
	if (!row) return null
	const sameConversation = await from()
		.where(
			and(
				eq(AssistantFeedback.conversationId, row.conversationId),
				eq(AssistantFeedback.organizationId, row.organizationId),
			),
		)
		.orderBy(AssistantFeedback.createdAt, AssistantFeedback.id)
		.limit(50)
	return {
		feedback: presentFeedback(row),
		conversation: sameConversation.map((entry) => presentFeedback(entry)),
	}
}

export async function loader({ request }: LoaderFunctionArgs) {
	await requireUserWithPermission(request, ASSISTANT_FEEDBACK_PERMISSION)
	const url = new URL(request.url)
	const filters = filtersSchema.parse(Object.fromEntries(url.searchParams))
	const [rows, rates, tools] = await Promise.all([
		listAssistantFeedback(filters),
		weeklyHelpfulRates(),
		feedbackTools(),
	])
	return { filters, rows, rates, tools }
}

export async function detailLoader({ request, params }: LoaderFunctionArgs) {
	await requireUserWithPermission(request, ASSISTANT_FEEDBACK_PERMISSION)
	const detail = await loadFeedbackDetail(params.id ?? '')
	if (!detail) throw new Response('Not found', { status: 404 })
	return detail
}
