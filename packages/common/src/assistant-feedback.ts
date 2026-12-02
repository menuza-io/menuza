import { z } from 'zod'

/**
 * Thumbs up or down on an AI assistant answer (#321). Pure rules shared by the
 * chat (the controls), the App (the save) and Admin (the view).
 *
 * What is kept: a rating, reasons, a short note, the names of the tools that
 * ran and the rated question and answer as text, with emails, phone numbers and
 * every guest value that appeared in a tool result already masked. What is never
 * kept: tool results, attachments, audio.
 */

export const ASSISTANT_RATINGS = ['up', 'down'] as const
export type AssistantRating = (typeof ASSISTANT_RATINGS)[number]

export const ASSISTANT_DOWN_REASONS = [
	'wrong_information',
	'wrong_action',
	'wrong_location',
	'too_slow',
	'did_not_understand',
	'other',
] as const
export type AssistantDownReason = (typeof ASSISTANT_DOWN_REASONS)[number]

export const ASSISTANT_NOTE_MAX = 500
/** The rated exchange as text, cut to this many characters each. */
export const ASSISTANT_EXCERPT_MAX = 2000
export const ASSISTANT_MAX_TOOLS = 12
export const ASSISTANT_MAX_SENSITIVE_TERMS = 40

/** The permission that lets Admin read assistant conversations (organization content). */
export const ASSISTANT_FEEDBACK_PERMISSION =
	'read:assistant_feedback:any' as const

/** Where the chat posts a rating: one per member per answer, changed or withdrawn. */
export const ASSISTANT_FEEDBACK_PATH = '/resources/assistant-feedback'

export const assistantFeedbackInputSchema = z
	.object({
		orgSlug: z.string().trim().min(1).max(100),
		/** One id per chat, so the rated answers of a conversation can be read together. */
		conversationId: z.string().trim().min(1).max(100),
		/** The assistant message's own id. */
		messageId: z.string().trim().min(1).max(100),
		rating: z.enum(ASSISTANT_RATINGS),
		reasons: z
			.array(z.enum(ASSISTANT_DOWN_REASONS))
			.max(ASSISTANT_DOWN_REASONS.length)
			.transform((reasons) => [...new Set(reasons)])
			.default([]),
		/** For a down: what went wrong. For an up: "What was helpful?". */
		note: z
			.string()
			.trim()
			.max(ASSISTANT_NOTE_MAX)
			.nullish()
			.transform((value) => value || null),
		/** Names of the tools that ran for this answer. */
		tools: z
			.array(
				z
					.string()
					.trim()
					.regex(/^[A-Za-z][A-Za-z0-9_.:-]{0,59}$/),
			)
			.max(ASSISTANT_MAX_TOOLS)
			.transform((tools) => [...new Set(tools)])
			.default([]),
		/** The rated question and answer, as text. Masked again on the server. */
		question: z.string().max(10_000).default(''),
		answer: z.string().max(20_000).default(''),
		/**
		 * Guest values that appeared in tool results (names, numbers, addresses),
		 * so the excerpt can be masked. Never stored.
		 */
		sensitiveTerms: z
			.array(z.string().trim().min(2).max(120))
			.max(ASSISTANT_MAX_SENSITIVE_TERMS)
			.default([]),
	})
	.superRefine((value, ctx) => {
		if (value.rating === 'up' && value.reasons.length > 0) {
			ctx.addIssue({
				code: 'custom',
				path: ['reasons'],
				message: 'A thumbs up has no reasons',
			})
		}
	})
export type AssistantFeedbackInput = z.infer<
	typeof assistantFeedbackInputSchema
>

export const assistantFeedbackWithdrawSchema = z.object({
	orgSlug: z.string().trim().min(1).max(100),
	messageId: z.string().trim().min(1).max(100),
})

// ---------------------------------------------------------------------------
// Masking guest details
// ---------------------------------------------------------------------------

const EMAIL =
	/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}.-]{1,253}\.[\p{L}]{2,24}/gu
const NUMBER_RUN = /(?<![\p{L}\p{N}])\+?\d[\d\s().-]{4,}\d(?![\p{L}\p{N}])/gu
const ARABIC_DIGITS = /[٠-٩۰-۹]/g
const MASK = '[hidden]'

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function westernDigits(value: string) {
	return value.replace(ARABIC_DIGITS, (digit) =>
		String('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(digit) % 10),
	)
}

/**
 * Hides what could identify a guest: emails, phone numbers and any of the
 * `terms` (guest values the chat saw in tool results). Order and table numbers
 * are short and stay. Run on the way in and again when Admin reads it.
 */
export function maskGuestDetails(
	value: string,
	terms: readonly string[] = [],
): string {
	let out = westernDigits(value).replace(EMAIL, MASK)
	out = out.replace(NUMBER_RUN, (match) =>
		match.replace(/\D/g, '').length >= 6 ? MASK : match,
	)
	const sorted = [...new Set(terms.map((term) => westernDigits(term).trim()))]
		.filter((term) => term.length >= 2)
		.sort((a, b) => b.length - a.length)
	for (const term of sorted) {
		out = out.replace(
			new RegExp(
				`(?<![\\p{L}\\p{N}])${escapeRegExp(term)}(?![\\p{L}\\p{N}])`,
				'giu',
			),
			MASK,
		)
	}
	return out
}

/** Keys of a tool result that hold guest details. */
const GUEST_KEY = /name|phone|mobile|email|address|contact|guest|customer|note/i

/**
 * Guest values in a tool's result: any string under a key that names a person,
 * a phone, an email, an address or a note, to any depth. The chat sends these
 * with a rating, only so the server can mask them in the excerpt.
 */
export function guestTermsFromToolOutput(output: unknown): string[] {
	const found = new Set<string>()
	const walk = (value: unknown, guest: boolean, depth: number) => {
		if (depth > 5 || found.size >= ASSISTANT_MAX_SENSITIVE_TERMS) return
		if (typeof value === 'string') {
			const trimmed = value.trim()
			if (guest && trimmed.length >= 2 && trimmed.length <= 120) {
				found.add(trimmed)
			}
		} else if (Array.isArray(value)) {
			for (const item of value.slice(0, 50)) walk(item, guest, depth + 1)
		} else if (value && typeof value === 'object') {
			for (const [key, item] of Object.entries(value).slice(0, 50)) {
				walk(item, guest || GUEST_KEY.test(key), depth + 1)
			}
		}
	}
	walk(output, false, 0)
	return [...found]
}

// ---------------------------------------------------------------------------
// Helpful rate per tool
// ---------------------------------------------------------------------------

/** What an answer with no tool is counted under in the per-tool figures. */
export const NO_TOOL = '(no tool)'

export type RatedAnswer = {
	rating: AssistantRating
	tools: readonly string[]
}

export type ToolHelpfulRate = {
	tool: string
	up: number
	down: number
	total: number
	/** Share of rated answers that got a thumbs up, 0 to 1. */
	helpfulRate: number
}

/**
 * Helpful rate per tool: an answer that ran several tools counts once under
 * each, one that ran none under `NO_TOOL`. Sorted by how many answers were rated,
 * then by name.
 */
export function helpfulRateByTool(
	answers: readonly RatedAnswer[],
): ToolHelpfulRate[] {
	const byTool = new Map<string, { up: number; down: number }>()
	for (const answer of answers) {
		const tools = answer.tools.length ? answer.tools : [NO_TOOL]
		for (const tool of new Set(tools)) {
			const entry = byTool.get(tool) ?? { up: 0, down: 0 }
			if (answer.rating === 'up') entry.up++
			else entry.down++
			byTool.set(tool, entry)
		}
	}
	return [...byTool.entries()]
		.map(([tool, { up, down }]) => ({
			tool,
			up,
			down,
			total: up + down,
			helpfulRate: up + down === 0 ? 0 : up / (up + down),
		}))
		.sort((a, b) => b.total - a.total || a.tool.localeCompare(b.tool))
}
