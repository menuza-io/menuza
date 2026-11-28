import { faker } from '@faker-js/faker'
import {
	ConfigFlag,
	db,
	eq,
	Organization,
	PhoneAgent,
	PhoneAgentTrainingRule,
} from '@repo/database'
import {
	buildAgentInstructions,
	createVerticalContext,
	DEFAULT_PHONE_AGENT_SETTINGS,
	faqIdForSuggestion,
	LEARNING_FLAG,
	promptContextFor,
	transferAvailability,
} from '@repo/phone-agent'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isLearningEnabled, applySuggestion } from './learning.server.ts'
import { getPhoneAgent } from './phone-agent.server.ts'
import { buildRuntimeConfig } from './runtime-config.server.ts'

// The general vertical: no scopes, hours from the business details.
vi.mock('./vertical.ts', async () => {
	const { generalVertical } = await import('@repo/phone-agent')
	return {
		phoneAgentVertical: generalVertical,
		businessMessageVariables: (business: string) => ({ business }),
	}
})
vi.mock('./vertical.server.ts', async () => {
	const { generalServerVertical } = await import('./vertical-general.server.ts')
	return { phoneAgentServerVertical: generalServerVertical }
})
vi.mock('./settings-history.server.ts', () => ({
	recordSettingsChange: vi.fn(),
	recordTrainingChange: vi.fn(),
}))

// The defaults turn on staff transfers without a staff phone, which no save accepts.
const VALID_SETTINGS = {
	...DEFAULT_PHONE_AGENT_SETTINGS,
	enabled: true,
	autoEscalate: false,
}

async function setup(settings: Record<string, unknown> = {}) {
	const [organization] = await db
		.insert(Organization)
		.values({
			name: faker.company.name(),
			slug: `learn-${Date.now()}-${faker.string.alphanumeric(6).toLowerCase()}`,
		})
		.returning()
	const orgId = organization!.id
	await getPhoneAgent(orgId)
	await db
		.update(PhoneAgent)
		.set({ settings: JSON.stringify({ ...VALID_SETTINGS, ...settings }) })
		.where(eq(PhoneAgent.organizationId, orgId))
	return orgId
}

async function setFlag(orgId: string, value: boolean | null) {
	await db
		.delete(ConfigFlag)
		.where(eq(ConfigFlag.key, LEARNING_FLAG))
		.catch(() => {})
	if (value === null) return
	await db.insert(ConfigFlag).values({
		key: LEARNING_FLAG,
		value,
		level: 'organization',
		organizationId: orgId,
	})
}

const apply = (
	orgId: string,
	kind: 'faq' | 'term' | 'rule',
	payload: Record<string, unknown>,
	suggestionId = 'sugg_abc123',
) =>
	applySuggestion({
		organizationId: orgId,
		userId: 'user',
		request: new Request('http://localhost/'),
		suggestionId,
		kind,
		payload,
	})

/** What the agent is told at the start of the next call, built the way the call does. */
async function nextCallPrompt(orgId: string) {
	const built = await buildRuntimeConfig({
		kind: 'test',
		orgId,
		scopeId: null,
		flow: 'published',
	})
	if (!built.ok) throw new Error(`no config: ${built.error}`)
	const now = new Date()
	const runtime = built.config
	const transfers = transferAvailability(runtime.settings, true)
	const context = createVerticalContext(
		(await import('@repo/phone-agent')).generalVertical,
		runtime,
		{ isOpen: true, now },
	)
	return buildAgentInstructions(
		promptContextFor(
			(await import('@repo/phone-agent')).generalVertical,
			context,
			{
				transfersAvailable: transfers.transfersAvailable,
				availableTransferCaseIds: transfers.availableTransferCaseIds,
				menuChoice: null,
			},
		),
	)
}

describe('isLearningEnabled', () => {
	beforeEach(async () => {
		await db.delete(ConfigFlag).where(eq(ConfigFlag.key, LEARNING_FLAG))
	})

	it('is off by default and only a literal true turns it on', async () => {
		const orgId = await setup()
		expect(await isLearningEnabled(orgId)).toBe(false)
		await db.insert(ConfigFlag).values({
			key: LEARNING_FLAG,
			value: 'true' as never,
			level: 'organization',
			organizationId: orgId,
		})
		// A string "true" is not the boolean.
		expect(await isLearningEnabled(orgId)).toBe(false)
		await db.delete(ConfigFlag).where(eq(ConfigFlag.key, LEARNING_FLAG))
		await setFlag(orgId, true)
		expect(await isLearningEnabled(orgId)).toBe(true)
	})

	it('is off for an organization that does not keep transcripts', async () => {
		const orgId = await setup({ saveTranscripts: false })
		await setFlag(orgId, true)
		expect(await isLearningEnabled(orgId)).toBe(false)
	})

	it('is per organization', async () => {
		const withFlag = await setup()
		const without = await setup()
		await setFlag(withFlag, true)
		expect(await isLearningEnabled(withFlag)).toBe(true)
		expect(await isLearningEnabled(without)).toBe(false)
	})
})

describe('applySuggestion', () => {
	it("puts an approved question into Knowledge and the next call's prompt", async () => {
		const orgId = await setup()
		const result = await apply(orgId, 'faq', {
			question: 'Do you have a kids menu?',
			answer: 'Yes, for children 12 and under, with half portions.',
			askedCount: 9,
		})
		expect(result).toEqual({ ok: true })

		const { settings } = await getPhoneAgent(orgId)
		expect(settings.faq).toEqual([
			{
				id: faqIdForSuggestion('sugg_abc123'),
				category: 'custom',
				question: 'Do you have a kids menu?',
				answer: 'Yes, for children 12 and under, with half portions.',
				scopeId: null,
			},
		])
		const prompt = await nextCallPrompt(orgId)
		expect(prompt).toContain('Do you have a kids menu?')
		expect(prompt).toContain('half portions')
	})

	it('is safe to repeat: approving twice adds one answer', async () => {
		const orgId = await setup()
		const payload = { question: 'Parking?', answer: 'Behind the building.' }
		expect(await apply(orgId, 'faq', payload)).toEqual({ ok: true })
		expect(await apply(orgId, 'faq', payload)).toEqual({ ok: true })
		expect((await getPhoneAgent(orgId)).settings.faq).toHaveLength(1)
	})

	it('needs an answer: a question alone would change nothing', async () => {
		const orgId = await setup()
		const result = await apply(orgId, 'faq', {
			question: 'Parking?',
			answer: '',
		})
		expect(result).toMatchObject({
			ok: false,
			fieldErrors: { answer: 'required' },
		})
		expect((await getPhoneAgent(orgId)).settings.faq).toEqual([])
	})

	it('adds a word the voice should say, or a key term, once', async () => {
		const orgId = await setup()
		expect(
			await apply(orgId, 'term', { term: 'Nguyen', sayAs: 'win' }),
		).toEqual({
			ok: true,
		})
		expect(
			await apply(orgId, 'term', { term: 'nguyen', sayAs: 'win' }),
		).toEqual({
			ok: true,
		})
		expect(
			await apply(orgId, 'term', { term: 'Shakshuka', sayAs: '' }),
		).toEqual({
			ok: true,
		})
		const { settings } = await getPhoneAgent(orgId)
		expect(settings.pronunciations).toEqual([{ term: 'Nguyen', sayAs: 'win' }])
		expect(settings.keyterms).toEqual(['Shakshuka'])
	})

	it("adds a training rule, which reaches the next call's prompt, once", async () => {
		const orgId = await setup()
		const payload = {
			category: 'escalation',
			title: 'Hand over allergy questions',
			description: 'Transfer to staff when a caller asks about an allergy.',
			priority: 'high',
		}
		expect(await apply(orgId, 'rule', payload)).toEqual({ ok: true })
		expect(await apply(orgId, 'rule', payload)).toEqual({ ok: true })
		const rules = await db
			.select()
			.from(PhoneAgentTrainingRule)
			.where(eq(PhoneAgentTrainingRule.organizationId, orgId))
		expect(rules).toHaveLength(1)
		expect(rules[0]).toMatchObject({ isActive: true, priority: 'high' })
		expect(await nextCallPrompt(orgId)).toContain('Hand over allergy questions')
	})

	it('refuses a payload that does not fit its kind', async () => {
		const orgId = await setup()
		expect(await apply(orgId, 'faq', { question: '' })).toMatchObject({
			ok: false,
		})
		expect(await apply(orgId, 'rule', { title: 'x' })).toMatchObject({
			ok: false,
		})
	})
})
