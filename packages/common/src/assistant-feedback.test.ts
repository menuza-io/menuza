import { describe, expect, it } from 'vitest'
import {
	assistantFeedbackInputSchema,
	guestTermsFromToolOutput,
	helpfulRateByTool,
	maskGuestDetails,
	NO_TOOL,
} from './assistant-feedback.ts'

const base = {
	orgSlug: 'acme',
	conversationId: 'conv_1',
	messageId: 'msg_1',
}

describe('assistantFeedbackInputSchema', () => {
	it('accepts a thumbs down with reasons and a note, and dedupes reasons and tools', () => {
		const parsed = assistantFeedbackInputSchema.parse({
			...base,
			rating: 'down',
			reasons: ['wrong_information', 'wrong_information', 'wrong_location'],
			note: '  Wrong shop  ',
			tools: ['pauseOrdering', 'pauseOrdering'],
		})
		expect(parsed.reasons).toEqual(['wrong_information', 'wrong_location'])
		expect(parsed.note).toBe('Wrong shop')
		expect(parsed.tools).toEqual(['pauseOrdering'])
	})

	it('accepts a thumbs up with what was helpful, but no reasons', () => {
		expect(
			assistantFeedbackInputSchema.parse({
				...base,
				rating: 'up',
				note: 'It found the right page',
			}).note,
		).toBe('It found the right page')
		expect(
			assistantFeedbackInputSchema.safeParse({
				...base,
				rating: 'up',
				reasons: ['other'],
			}).success,
		).toBe(false)
	})

	it('refuses silly input', () => {
		for (const bad of [
			{ ...base, rating: 'meh' },
			{ ...base, rating: 'down', reasons: ['not_a_reason'] },
			{ ...base, rating: 'down', note: 'x'.repeat(501) },
			{ ...base, rating: 'down', tools: ['bad tool name!'] },
			{ ...base, messageId: '', rating: 'up' },
		]) {
			expect(assistantFeedbackInputSchema.safeParse(bad).success).toBe(false)
		}
	})
})

describe('maskGuestDetails', () => {
	it('hides emails, phone numbers and the guest values the tools returned', () => {
		const out = maskGuestDetails(
			'Maria Lopez (maria@example.com, +1 (212) 555-1234) ordered for 14 Elm Street. Order W-0042 at table 7.',
			['Maria Lopez', '14 Elm Street'],
		)
		expect(out).not.toMatch(/maria|example\.com|555|elm street/i)
		// Order and table numbers are not guest details.
		expect(out).toContain('W-0042')
		expect(out).toContain('table 7')
	})

	it('is the same when applied twice', () => {
		const once = maskGuestDetails('Call 212-555-1234', ['Sam'])
		expect(maskGuestDetails(once, ['Sam'])).toBe(once)
	})
})

describe('guestTermsFromToolOutput', () => {
	it('collects strings under keys that name a person, number or address, at any depth', () => {
		expect(
			guestTermsFromToolOutput({
				orders: [
					{ id: 'o1', number: 'W-1', customerName: 'Maria Lopez', total: 12 },
					{ id: 'o2', contact: { phone: '+12125551234', email: 'm@x.io' } },
				],
				status: 'ok',
				deliveryAddress: '14 Elm Street',
			}).sort(),
		).toEqual(['+12125551234', '14 Elm Street', 'Maria Lopez', 'm@x.io'].sort())
	})

	it('ignores non-guest text and non-objects', () => {
		expect(guestTermsFromToolOutput('Opened the page')).toEqual([])
		expect(guestTermsFromToolOutput({ title: 'Home', status: 'ok' })).toEqual(
			[],
		)
	})
})

describe('helpfulRateByTool', () => {
	it('counts an answer once under each tool it ran, and none under (no tool)', () => {
		const rates = helpfulRateByTool([
			{ rating: 'up', tools: ['pause'] },
			{ rating: 'down', tools: ['pause', 'navigate'] },
			{ rating: 'up', tools: ['navigate'] },
			{ rating: 'up', tools: ['navigate'] },
			{ rating: 'down', tools: [] },
		])
		expect(rates).toEqual([
			{ tool: 'navigate', up: 2, down: 1, total: 3, helpfulRate: 2 / 3 },
			{ tool: 'pause', up: 1, down: 1, total: 2, helpfulRate: 0.5 },
			{ tool: NO_TOOL, up: 0, down: 1, total: 1, helpfulRate: 0 },
		])
	})
})
