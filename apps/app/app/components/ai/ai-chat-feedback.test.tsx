// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { AIChat, type AIChatFeedback } from '@repo/ai'
import { render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

function answer(text: string, tool?: { name: string; output: unknown }) {
	const chunks: Array<Record<string, unknown>> = [{ type: 'start' }]
	if (tool) {
		// The tool runs in its own step, so the answer's last step has no tool call
		// and the chat does not send the conversation again by itself.
		chunks.push(
			{ type: 'start-step' },
			{
				type: 'tool-input-available',
				toolCallId: 'call_1',
				toolName: tool.name,
				input: {},
			},
			{
				type: 'tool-output-available',
				toolCallId: 'call_1',
				output: tool.output,
			},
			{ type: 'finish-step' },
		)
	}
	chunks.push(
		{ type: 'start-step' },
		{ type: 'text-start', id: 't1' },
		{ type: 'text-delta', id: 't1', delta: text },
		{ type: 'text-end', id: 't1' },
		{ type: 'finish-step' },
		{ type: 'finish' },
	)
	return new Response(
		chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') +
			'data: [DONE]\n\n',
		{
			headers: {
				'content-type': 'text/event-stream',
				'x-vercel-ai-ui-message-stream': 'v1',
			},
		},
	)
}

beforeEach(() => {
	i18n.load('en', {})
	i18n.activate('en')
	window.sessionStorage.clear()
	Element.prototype.scrollTo ??= () => {}
	Element.prototype.getAnimations ??= () => []
	globalThis.ResizeObserver ??= class {
		observe() {}
		unobserve() {}
		disconnect() {}
	} as unknown as typeof ResizeObserver
})

afterEach(() => vi.unstubAllGlobals())

async function ask(
	feedback: AIChatFeedback | undefined,
	response = answer('You are open until 9 pm.'),
) {
	vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response))
	const user = userEvent.setup()
	render(
		<I18nProvider i18n={i18n}>
			<AIChat orgSlug="acme" persistKey="test" feedback={feedback} />
		</I18nProvider>,
	)
	await user.type(screen.getByRole('textbox'), 'When do we close?{Enter}')
	await screen.findByText('You are open until 9 pm.')
	return user
}

const makeFeedback = (): AIChatFeedback & {
	save: ReturnType<typeof vi.fn>
	withdraw: ReturnType<typeof vi.fn>
} => ({
	save: vi.fn().mockResolvedValue(undefined),
	withdraw: vi.fn().mockResolvedValue(undefined),
})

test('shows no thumbs when the chat is not given a feedback handler', async () => {
	await ask(undefined)
	expect(screen.queryByRole('button', { name: 'Good answer' })).toBeNull()
	expect(screen.queryByRole('button', { name: 'Bad answer' })).toBeNull()
})

test('a thumbs up is saved at once and offers "What was helpful?"', async () => {
	const feedback = makeFeedback()
	const user = await ask(feedback)
	await user.click(await screen.findByRole('button', { name: 'Good answer' }))

	await waitFor(() => expect(feedback.save).toHaveBeenCalledTimes(1))
	const call = feedback.save.mock.calls[0]![0]
	expect(call).toMatchObject({
		value: { rating: 'up', reasons: [], note: null },
		context: {
			question: 'When do we close?',
			answer: 'You are open until 9 pm.',
			tools: [],
		},
	})
	expect(call.conversationId).toBeTruthy()
	expect(call.messageId).toBeTruthy()

	await user.type(
		await screen.findByLabelText('What was helpful? (optional)'),
		'It was quick',
	)
	await user.click(screen.getByRole('button', { name: 'Send feedback' }))
	await waitFor(() => expect(feedback.save).toHaveBeenCalledTimes(2))
	expect(feedback.save.mock.calls[1]![0].value).toEqual({
		rating: 'up',
		reasons: [],
		note: 'It was quick',
	})
})

test('a thumbs down asks what went wrong and needs a reason', async () => {
	const feedback = makeFeedback()
	const user = await ask(feedback)
	await user.click(await screen.findByRole('button', { name: 'Bad answer' }))
	// Nothing is sent until the member sends the form.
	expect(feedback.save).not.toHaveBeenCalled()
	const send = screen.getByRole('button', { name: 'Send feedback' })
	expect(send).toBeDisabled()
	await user.click(screen.getByRole('checkbox', { name: 'Wrong location' }))
	await user.click(screen.getByRole('checkbox', { name: 'Too slow' }))
	await user.type(
		screen.getByLabelText('Anything else? (optional)'),
		'Wrong shop',
	)
	await user.click(send)

	await waitFor(() => expect(feedback.save).toHaveBeenCalledTimes(1))
	expect(feedback.save.mock.calls[0]![0].value).toEqual({
		rating: 'down',
		reasons: ['wrong_location', 'too_slow'],
		note: 'Wrong shop',
	})
	expect(await screen.findByText('Thanks for the feedback')).toBeTruthy()
})

test("a failed save keeps the member's choices and lets them try again", async () => {
	const feedback = makeFeedback()
	feedback.save.mockRejectedValueOnce(new Error('offline'))
	const user = await ask(feedback)
	await user.click(await screen.findByRole('button', { name: 'Bad answer' }))
	await user.click(screen.getByRole('checkbox', { name: 'Wrong information' }))
	await user.type(
		screen.getByLabelText('Anything else? (optional)'),
		'It was wrong',
	)
	await user.click(screen.getByRole('button', { name: 'Send feedback' }))

	expect(await screen.findByRole('alert')).toHaveTextContent(
		"Your feedback couldn't be saved",
	)
	expect(
		screen.getByRole('checkbox', { name: 'Wrong information' }),
	).toBeChecked()
	expect(screen.getByLabelText('Anything else? (optional)')).toHaveValue(
		'It was wrong',
	)
	await user.click(screen.getByRole('button', { name: 'Try again' }))
	await waitFor(() => expect(feedback.save).toHaveBeenCalledTimes(2))
	expect(feedback.save.mock.calls[1]![0].value).toEqual({
		rating: 'down',
		reasons: ['wrong_information'],
		note: 'It was wrong',
	})
	await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
})

test('a rating can be changed and withdrawn', async () => {
	const feedback = makeFeedback()
	const user = await ask(feedback)
	await user.click(await screen.findByRole('button', { name: 'Good answer' }))
	await waitFor(() => expect(feedback.save).toHaveBeenCalledTimes(1))
	// Change of mind: down, with a reason.
	await user.click(screen.getByRole('button', { name: 'Bad answer' }))
	await user.click(
		screen.getByRole('checkbox', { name: 'Did the wrong thing' }),
	)
	await user.click(screen.getByRole('button', { name: 'Send feedback' }))
	await waitFor(() => expect(feedback.save).toHaveBeenCalledTimes(2))
	expect(feedback.save.mock.calls[1]![0].messageId).toBe(
		feedback.save.mock.calls[0]![0].messageId,
	)
	// Pressing the saved thumb takes it back.
	await user.click(screen.getByRole('button', { name: 'Bad answer' }))
	await waitFor(() => expect(feedback.withdraw).toHaveBeenCalledTimes(1))
	expect(feedback.withdraw).toHaveBeenCalledWith(
		feedback.save.mock.calls[0]![0].messageId,
	)
	expect(screen.getByRole('button', { name: 'Bad answer' })).toHaveAttribute(
		'aria-pressed',
		'false',
	)
})

test('sends the tools that ran and the guest values they returned, so the server can mask them', async () => {
	const feedback = makeFeedback()
	const user = await ask(
		feedback,
		answer('You are open until 9 pm.', {
			name: 'lookupOrders',
			output: { orders: [{ number: 'W-1', customerName: 'Maria Lopez' }] },
		}),
	)
	await user.click(await screen.findByRole('button', { name: 'Good answer' }))
	await waitFor(() => expect(feedback.save).toHaveBeenCalled())
	expect(feedback.save.mock.calls[0]![0].context).toMatchObject({
		tools: ['lookupOrders'],
		sensitiveTerms: ['Maria Lopez'],
	})
	// The tool's result itself is never part of what is sent.
	expect(JSON.stringify(feedback.save.mock.calls[0]![0])).not.toContain('W-1')
})
