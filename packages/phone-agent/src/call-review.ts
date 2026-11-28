import { z } from 'zod'

/**
 * Operator judgement of how the agent handled a call (#354). A review belongs
 * to the member who wrote it (one per member per call, editable). The note is
 * free text that may hold guest details, so it is stored only in the region
 * with the call and never leaves it: the control plane and the logs see
 * counts at most.
 */

export const CALL_REVIEW_VERDICTS = ['good', 'needs_improvement'] as const
export type CallReviewVerdict = (typeof CALL_REVIEW_VERDICTS)[number]

export const CALL_REVIEW_REASONS = [
	'didnt_understand',
	'wrong_or_missing_answer',
	'should_have_transferred',
	'transferred_unnecessarily',
	'order_mistake',
	'too_slow_or_wordy',
	'other',
] as const
export type CallReviewReason = (typeof CALL_REVIEW_REASONS)[number]

export const CALL_REVIEW_NOTE_MAX = 1000

/** Which review state the calls list filters by. */
export const CALL_REVIEW_FILTERS = ['needs_improvement', 'unreviewed'] as const
export type CallReviewFilter = (typeof CALL_REVIEW_FILTERS)[number]

export const callReviewInputSchema = z
	.object({
		verdict: z.enum(CALL_REVIEW_VERDICTS),
		reasons: z
			.array(z.enum(CALL_REVIEW_REASONS))
			.max(CALL_REVIEW_REASONS.length)
			.transform((reasons) => [...new Set(reasons)])
			.default([]),
		note: z
			.string()
			.trim()
			.max(CALL_REVIEW_NOTE_MAX)
			.nullish()
			.transform((value) => value || null),
		/** Index of the transcript turn the review refers to. */
		transcriptOffset: z.number().int().min(0).max(1000).nullish().default(null),
	})
	.superRefine((value, ctx) => {
		if (value.verdict === 'needs_improvement' && value.reasons.length === 0) {
			ctx.addIssue({
				code: 'custom',
				path: ['reasons'],
				message: 'Choose at least one reason',
			})
		}
		if (value.verdict === 'good' && value.reasons.length > 0) {
			ctx.addIssue({
				code: 'custom',
				path: ['reasons'],
				message: 'A good call has no reasons',
			})
		}
	})
export type CallReviewInput = z.infer<typeof callReviewInputSchema>

/** What the weekly count on the overview is made of: numbers only. */
export type CallReviewStats = {
	days: number
	needsImprovement: number
	good: number
	byReason: Partial<Record<CallReviewReason, number>>
}

export function isCallReviewReason(value: unknown): value is CallReviewReason {
	return (
		typeof value === 'string' &&
		(CALL_REVIEW_REASONS as readonly string[]).includes(value)
	)
}
