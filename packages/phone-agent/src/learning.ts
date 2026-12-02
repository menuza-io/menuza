import { z } from 'zod'
import { DEFINITION_ID_PATTERN, TRAINING_RULE_PRIORITIES } from './constants.ts'
import { FAQ_ANSWER_MAX, FAQ_QUESTION_MAX } from './faq.ts'

/**
 * Training suggested from real calls (#200). Pure rules shared by the region
 * (which drafts suggestions from transcripts and keeps them) and the App (which
 * applies an approved one through the existing knowledge action).
 *
 * Call content is guest data: it is drafted only in the region that holds the
 * calls, with caller numbers and names removed first (`redactCallerDetails`),
 * and anything a model sends back that still looks like a number or a name is
 * dropped (`mentionsCallerDetails`). A suggestion changes nothing until an
 * operator approves it.
 */

export const LEARNING_FLAG = 'phone_agent.learning'

/** At most this many suggestions wait for a decision at once. */
export const MAX_OPEN_SUGGESTIONS = 10
/** An undecided suggestion expires after this many days. */
export const SUGGESTION_EXPIRY_DAYS = 30
/** A rejected suggestion is not proposed again for this many days. */
export const REJECTED_SUGGESTION_MEMORY_DAYS = 90
/** Calls read for one drafting run, newest marked first. */
export const MAX_CALLS_PER_DRAFT_RUN = 120
/** How far back a drafting run reads (and a search may reach by default). */
export const DRAFT_WINDOW_DAYS = 14

export const SUGGESTION_KINDS = ['faq', 'term', 'rule'] as const
export type SuggestionKind = (typeof SUGGESTION_KINDS)[number]

export const SUGGESTION_STATUSES = [
	'open',
	'approved',
	'rejected',
	'expired',
] as const
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number]

/** Free text a suggestion may carry; the same caps as the knowledge it becomes. */
const text = (max: number) => z.string().trim().min(1).max(max)

export const FaqSuggestionPayloadSchema = z.object({
	question: text(FAQ_QUESTION_MAX),
	/** A draft answer, or empty when the calls do not say what the answer is. */
	answer: z.string().trim().max(FAQ_ANSWER_MAX).default(''),
	/** How many calls asked it. */
	askedCount: z.number().int().min(1).max(10_000).default(1),
})
export const TermSuggestionPayloadSchema = z.object({
	term: text(60),
	/** How the voice should say it, when the term is mispronounced. */
	sayAs: z.string().trim().max(120).default(''),
	askedCount: z.number().int().min(1).max(10_000).default(1),
})
export const RuleSuggestionPayloadSchema = z.object({
	category: z
		.string()
		.trim()
		.regex(DEFINITION_ID_PATTERN)
		.default('escalation'),
	title: text(120),
	description: text(1000),
	priority: z.enum(TRAINING_RULE_PRIORITIES).default('medium'),
})

export const SUGGESTION_PAYLOAD_SCHEMAS = {
	faq: FaqSuggestionPayloadSchema,
	term: TermSuggestionPayloadSchema,
	rule: RuleSuggestionPayloadSchema,
} as const

export type FaqSuggestionPayload = z.infer<typeof FaqSuggestionPayloadSchema>
export type TermSuggestionPayload = z.infer<typeof TermSuggestionPayloadSchema>
export type RuleSuggestionPayload = z.infer<typeof RuleSuggestionPayloadSchema>

export type SuggestionDraft =
	| { kind: 'faq'; payload: FaqSuggestionPayload }
	| { kind: 'term'; payload: TermSuggestionPayload }
	| { kind: 'rule'; payload: RuleSuggestionPayload }

/** What an operator may send back when approving: the (edited) payload of the kind. */
export const approveSuggestionSchema = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('faq'), payload: FaqSuggestionPayloadSchema }),
	z.object({ kind: z.literal('term'), payload: TermSuggestionPayloadSchema }),
	z.object({ kind: z.literal('rule'), payload: RuleSuggestionPayloadSchema }),
])

/** The wire shape of one suggestion as the browser reads it from the region. */
export const suggestionViewSchema = z.object({
	id: z.string(),
	kind: z.enum(SUGGESTION_KINDS),
	payload: z.record(z.string(), z.unknown()),
	/** The calls it came from, so an operator can open them. */
	sourceCalls: z.array(
		z.object({
			id: z.string(),
			startedAt: z.string().nullable(),
			summary: z.string().nullable(),
		}),
	),
	status: z.enum(SUGGESTION_STATUSES),
	createdAt: z.string(),
	expiresAt: z.string(),
})
export type SuggestionView = z.infer<typeof suggestionViewSchema>

// ---------------------------------------------------------------------------
// Removing caller numbers and names
// ---------------------------------------------------------------------------

const EMAIL =
	/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}.-]{1,253}\.[\p{L}]{2,24}/gu
/** A run of digits with the usual separators: `+1 (212) 555-1234`, `212.555.1234`. */
const NUMBER_RUN = /(?<![\p{L}\p{N}])\+?\d[\d\s().-]{4,}\d(?![\p{L}\p{N}])/gu
const SPOKEN_DIGITS = [
	'zero',
	'oh',
	'one',
	'two',
	'three',
	'four',
	'five',
	'six',
	'seven',
	'eight',
	'nine',
]
const SPOKEN_NUMBER = new RegExp(
	`\\b(?:(?:${SPOKEN_DIGITS.join('|')})[\\s,-]+){5,}(?:${SPOKEN_DIGITS.join('|')})\\b`,
	'giu',
)
const ARABIC_DIGITS = /[٠-٩۰-۹]/g
/** Words that introduce a name: "my name is Maria", "this is Sam", "اسمي سارة". */
const NAME_INTRO =
	/\b([Mm]y name is|[Mm]y name's|[Nn]ame is|[Tt]his is|[Ii] am|[Ii]'m|[Ii]t's|[Ss]peaking with|[Cc]alling for|[Uu]nder the name|[Aa]sk for|[Ss]peak to|[Ss]peaking to)\s+(\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*){0,2})/gu
const NAME_INTRO_AR = /(اسمي|معك|الاسم)\s+(\S+(?:\s+\S+)?)/gu

const NUMBER_MARK = '[number]'
const NAME_MARK = '[name]'
const EMAIL_MARK = '[email]'

/** Arabic-Indic and Persian digits as 0-9, so a number written in them is still a number. */
function westernDigits(value: string) {
	return value.replace(ARABIC_DIGITS, (digit) =>
		String('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹'.indexOf(digit) % 10),
	)
}

function escapeRegExp(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The words of the names a call is known to carry (customer, request, caller). */
function nameTokens(names: readonly string[]) {
	const tokens = new Set<string>()
	for (const name of names) {
		const trimmed = name.trim()
		if (trimmed.length < 2) continue
		tokens.add(trimmed)
		for (const part of trimmed.split(/\s+/u)) {
			if (part.length >= 2) tokens.add(part)
		}
	}
	// Longest first, so "Maria Lopez" goes before "Maria".
	return [...tokens].sort((a, b) => b.length - a.length)
}

/**
 * Removes what could identify a caller from call text before it reaches a
 * model: email addresses, phone numbers (digits and spoken digits), the names
 * the call is known to carry and a name said after "my name is" and the like.
 */
export function redactCallerDetails(
	value: string,
	knownNames: readonly string[] = [],
): string {
	let out = westernDigits(value).replace(EMAIL, EMAIL_MARK)
	out = out.replace(NUMBER_RUN, (match) =>
		match.replace(/\D/g, '').length >= 6 ? NUMBER_MARK : match,
	)
	out = out.replace(SPOKEN_NUMBER, NUMBER_MARK)
	for (const token of nameTokens(knownNames)) {
		out = out.replace(
			new RegExp(
				`(?<![\\p{L}\\p{N}])${escapeRegExp(token)}(?![\\p{L}\\p{N}])`,
				'giu',
			),
			NAME_MARK,
		)
	}
	out = out.replace(NAME_INTRO, `$1 ${NAME_MARK}`)
	out = out.replace(NAME_INTRO_AR, `$1 ${NAME_MARK}`)
	return out
}

/**
 * The names a speaker introduces themselves or a booking with ("my name is
 * Maria Lopez"): known for the rest of that call, so a later "thanks Maria" is
 * removed too.
 */
export function introducedNames(value: string): string[] {
	const found: string[] = []
	for (const pattern of [NAME_INTRO, NAME_INTRO_AR]) {
		for (const match of value.matchAll(
			new RegExp(pattern.source, pattern.flags),
		)) {
			const name = match[2]?.trim()
			if (name) found.push(name)
		}
	}
	return found
}

/**
 * Whether `value` still holds something `redactCallerDetails` would remove, or
 * a name the call carried. A model's suggestion that does is dropped, never
 * stored.
 */
export function mentionsCallerDetails(
	value: string,
	knownNames: readonly string[] = [],
): boolean {
	return redactCallerDetails(value, knownNames) !== westernDigits(value)
}

/** Every string inside a suggestion payload, for the caller-detail check. */
export function payloadStrings(payload: Record<string, unknown>): string[] {
	return Object.values(payload).filter(
		(value): value is string => typeof value === 'string',
	)
}

// ---------------------------------------------------------------------------
// Fingerprints: "not proposed again for 90 days"
// ---------------------------------------------------------------------------

/** What makes two suggestions the same one: the subject, not the wording of the answer. */
export function suggestionSubject(draft: SuggestionDraft): string {
	switch (draft.kind) {
		case 'faq':
			return draft.payload.question
		case 'term':
			return draft.payload.term
		case 'rule':
			return draft.payload.title
	}
}

/** Lower case, letters and numbers only, single spaces: stable across wording noise. */
export function normalizeSubject(value: string): string {
	return value
		.normalize('NFKC')
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
}

/** The string hashed into a fingerprint (the caller hashes it: this stays pure). */
export function suggestionFingerprintInput(draft: SuggestionDraft): string {
	return `${draft.kind}:${normalizeSubject(suggestionSubject(draft))}`
}

/** An id for the FAQ entry an approved suggestion becomes, stable across retries. */
export function faqIdForSuggestion(suggestionId: string): string {
	const slug = suggestionId.toLowerCase().replace(/[^a-z0-9]+/g, '')
	return `custom_${slug.slice(0, 24) || 'suggestion'}`
}
