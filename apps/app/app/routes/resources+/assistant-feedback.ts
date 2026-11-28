import { requireUserId } from '@repo/auth'
import {
	ASSISTANT_EXCERPT_MAX,
	assistantFeedbackInputSchema,
	assistantFeedbackWithdrawSchema,
	maskGuestDetails,
} from '@repo/common/assistant-feedback'
import { and, AssistantFeedback, db, eq } from '@repo/database'
import { type ActionFunctionArgs } from 'react-router'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	ASSISTANT_FEEDBACK_RATE_LIMIT,
	checkRateLimit,
} from '#app/utils/rate-limit.server.ts'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

/** The text as it is kept: guest details masked, cut to the excerpt length. */
const excerpt = (value: string, terms: readonly string[]) =>
	maskGuestDetails(value, terms).slice(0, ASSISTANT_EXCERPT_MAX)

/**
 * `PUT /resources/assistant-feedback`: a member rates one assistant answer
 * (thumbs up or down, reasons, a note) or changes that rating; `DELETE`
 * withdraws it. One rating per member per answer. The rated question and answer
 * are saved as text with emails, phone numbers and the guest values the chat
 * saw in tool results masked; tool results are never sent or kept (#321).
 */
export async function action({ request }: ActionFunctionArgs) {
	if (request.method !== 'PUT' && request.method !== 'DELETE') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	const userId = await requireUserId(request)
	// Both writes share one limit, taken before anything is read or looked up.
	const limit = await checkRateLimit(
		{ type: 'user', value: userId },
		ASSISTANT_FEEDBACK_RATE_LIMIT,
	)
	if (!limit.allowed) {
		return Response.json(
			{ error: 'rate_limited' },
			{
				status: 429,
				headers: {
					...NO_STORE,
					'Retry-After': String(
						Math.max(
							1,
							Math.ceil((limit.resetAt.getTime() - Date.now()) / 1000),
						),
					),
				},
			},
		)
	}
	const body: unknown = await request.json().catch(() => null)

	if (request.method === 'DELETE') {
		const parsed = assistantFeedbackWithdrawSchema.safeParse(body)
		if (!parsed.success) {
			return Response.json(
				{ error: 'invalid_request' },
				{ status: 400, headers: NO_STORE },
			)
		}
		const organization = await requireUserOrganization(
			request,
			parsed.data.orgSlug,
			{ id: true },
		)
		const removed = await db
			.delete(AssistantFeedback)
			.where(
				and(
					eq(AssistantFeedback.userId, userId),
					eq(AssistantFeedback.organizationId, organization.id!),
					eq(AssistantFeedback.messageId, parsed.data.messageId),
				),
			)
			.returning({ id: AssistantFeedback.id })
		return Response.json(
			{ ok: true, removed: removed.length },
			{ headers: NO_STORE },
		)
	}

	const parsed = assistantFeedbackInputSchema.safeParse(body)
	if (!parsed.success) {
		return Response.json(
			{ error: 'invalid_request' },
			{ status: 400, headers: NO_STORE },
		)
	}
	const input = parsed.data
	const organization = await requireUserOrganization(request, input.orgSlug, {
		id: true,
	})
	const values = {
		organizationId: organization.id!,
		conversationId: input.conversationId,
		rating: input.rating,
		reasons: input.rating === 'down' ? input.reasons : [],
		// The note can quote a guest as easily as the answer can.
		note: input.note ? excerpt(input.note, input.sensitiveTerms) : null,
		toolsUsed: input.tools,
		question: excerpt(input.question, input.sensitiveTerms),
		answer: excerpt(input.answer, input.sensitiveTerms),
	}
	await db
		.insert(AssistantFeedback)
		.values({ ...values, userId, messageId: input.messageId })
		.onConflictDoUpdate({
			target: [AssistantFeedback.userId, AssistantFeedback.messageId],
			set: { ...values, updatedAt: new Date() },
		})
	return Response.json({ ok: true }, { headers: NO_STORE })
}
