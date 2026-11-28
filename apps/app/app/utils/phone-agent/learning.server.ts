import { getFeatureFlag } from '@repo/common/feature-flags'
import {
	FAQ_MAX_ENTRIES,
	faqIdForSuggestion,
	LEARNING_FLAG,
	type PhoneAgentSettings,
	TrainingRuleInputSchema,
	trainingRuleCategorySchema,
	type SuggestionKind,
	SUGGESTION_PAYLOAD_SCHEMAS,
} from '@repo/phone-agent'
import { type z } from 'zod'
import {
	getPhoneAgent,
	listTrainingRules,
	saveTrainingRule,
} from './phone-agent.server.ts'
import { settingsError } from './settings-errors.ts'
import { recordTrainingChange } from './settings-history.server.ts'
import {
	patchPhoneAgentSettings,
	settingsVersions,
} from './settings-patch.server.ts'
import { canAddTrainingRule } from './training-rules.server.ts'
import { phoneAgentVertical } from './vertical.ts'

/**
 * Whether the organization gets the call search and training suggestions
 * (#200): the flag `phone_agent.learning` (default off, only a literal `true`)
 * and call transcripts kept. Without transcripts there is nothing to search or
 * learn from. The regional node trusts the answer through a claim on the calls
 * token, so this is the one place that decides.
 */
export async function isLearningEnabled(orgId: string): Promise<boolean> {
	if (
		(await getFeatureFlag(LEARNING_FLAG, { organizationId: orgId })) !== true
	) {
		return false
	}
	return (await getPhoneAgent(orgId)).settings.saveTranscripts !== false
}

export type ApplySuggestionResult =
	| { ok: true }
	| { ok: false; error?: string; fieldErrors?: Record<string, string> }

type Applied = {
	organizationId: string
	userId: string
	request: Request
	suggestionId: string
	kind: SuggestionKind
	payload: unknown
}

const sameText = (a: string, b: string) =>
	a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase()

/**
 * Puts an approved suggestion into the agent's knowledge, through the code the
 * Knowledge page already uses (the settings patch for questions, spoken words
 * and key terms; the training rule store for rules). Repeating it changes
 * nothing: a question has an id derived from the suggestion, a word or term is
 * not added twice, and a rule with the same title and text is not added twice.
 * Everything is validated again here: the payload comes from the browser.
 */
export async function applySuggestion(
	input: Applied,
): Promise<ApplySuggestionResult> {
	const { organizationId, userId, request } = input
	const schema = SUGGESTION_PAYLOAD_SCHEMAS[input.kind]
	const parsed = schema.safeParse(input.payload)
	if (!parsed.success) {
		return { ok: false, error: settingsError('invalid_fields') }
	}

	if (input.kind === 'rule') {
		const rule = TrainingRuleInputSchema.extend({
			category: trainingRuleCategorySchema(phoneAgentVertical),
		}).safeParse({
			...(parsed.data as z.infer<typeof SUGGESTION_PAYLOAD_SCHEMAS.rule>),
			isActive: true,
			scopeId: null,
		})
		if (!rule.success)
			return { ok: false, error: settingsError('invalid_fields') }
		const existing = await listTrainingRules(organizationId)
		if (
			existing.some(
				(entry) =>
					sameText(entry.title, rule.data.title) &&
					sameText(entry.description, rule.data.description),
			)
		) {
			return { ok: true }
		}
		if (!(await canAddTrainingRule(organizationId))) {
			return { ok: false, error: 'rule_limit' }
		}
		const saved = await saveTrainingRule(organizationId, rule.data)
		if (!saved.ok) return { ok: false, error: saved.error }
		await recordTrainingChange({
			organizationId,
			userId,
			request,
			change: 'saved',
			ruleId: saved.id,
			title: rule.data.title,
		})
		return { ok: true }
	}

	const agent = await getPhoneAgent(organizationId)
	const settings: PhoneAgentSettings = agent.settings
	const versions = settingsVersions(settings)

	if (input.kind === 'faq') {
		const faq = parsed.data as z.infer<typeof SUGGESTION_PAYLOAD_SCHEMAS.faq>
		const id = faqIdForSuggestion(input.suggestionId)
		if (settings.faq.some((entry) => entry.id === id)) return { ok: true }
		// A question with no answer is left out of the prompt, so it would
		// change nothing: the operator writes the answer before approving.
		if (!faq.answer.trim()) {
			return { ok: false, fieldErrors: { answer: settingsError('required') } }
		}
		if (settings.faq.length >= FAQ_MAX_ENTRIES) {
			return { ok: false, error: settingsError('too_many', FAQ_MAX_ENTRIES) }
		}
		const patched = await patchPhoneAgentSettings({
			organizationId,
			userId,
			request,
			versions,
			patch: {
				faq: [
					...settings.faq,
					{
						id,
						category: 'custom',
						question: faq.question,
						answer: faq.answer,
						scopeId: null,
					},
				],
			},
		})
		return patched.ok ? { ok: true } : patched
	}

	const term = parsed.data as z.infer<typeof SUGGESTION_PAYLOAD_SCHEMAS.term>
	if (term.sayAs.trim()) {
		if (
			settings.pronunciations.some((entry) => sameText(entry.term, term.term))
		) {
			return { ok: true }
		}
		const patched = await patchPhoneAgentSettings({
			organizationId,
			userId,
			request,
			versions,
			patch: {
				pronunciations: [
					...settings.pronunciations,
					{ term: term.term, sayAs: term.sayAs },
				],
			},
		})
		return patched.ok ? { ok: true } : patched
	}
	if (settings.keyterms.some((entry) => sameText(entry, term.term))) {
		return { ok: true }
	}
	const patched = await patchPhoneAgentSettings({
		organizationId,
		userId,
		request,
		versions,
		patch: { keyterms: [...settings.keyterms, term.term] },
	})
	return patched.ok ? { ok: true } : patched
}
