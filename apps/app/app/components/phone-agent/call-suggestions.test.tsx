// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CallSuggestionsSection } from './call-suggestions.tsx'

const mocks = vi.hoisted(() => ({ request: vi.fn() }))
vi.mock('#app/hooks/use-phone-calls.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	usePhoneCallsClient: () => mocks.request,
}))

const faqSuggestion = {
	id: 'sugg_1',
	kind: 'faq',
	payload: { question: 'Do you have a kids menu?', answer: '', askedCount: 9 },
	sourceCalls: [
		{ id: 'call_1', startedAt: '2026-11-20T18:00:00.000Z', summary: null },
		{ id: 'call_2', startedAt: '2026-11-21T18:00:00.000Z', summary: null },
	],
	status: 'open',
	createdAt: '2026-11-22T10:00:00.000Z',
	expiresAt: '2026-12-22T10:00:00.000Z',
}

function renderSection(canEdit = true) {
	const apply = vi.fn()
	const router = createMemoryRouter(
		[
			{
				path: '/:orgSlug/phone-agent/knowledge',
				element: <CallSuggestionsSection orgSlug="acme" canEdit={canEdit} />,
				action: async ({ request }) => {
					const body = await request.json()
					return apply(body)
				},
			},
		],
		{ initialEntries: ['/acme/phone-agent/knowledge'] },
	)
	render(
		<I18nProvider i18n={i18n}>
			<RouterProvider router={router} />
		</I18nProvider>,
	)
	return { apply }
}

describe('CallSuggestionsSection', () => {
	beforeEach(() => {
		i18n.loadAndActivate({ locale: 'en', messages: {} })
		mocks.request.mockReset()
	})
	afterEach(() => cleanup())

	it('says so when there is nothing to decide', async () => {
		mocks.request.mockResolvedValue({ suggestions: [] })
		renderSection()
		expect(await screen.findByText(/No suggestions right now/)).toBeTruthy()
	})

	it('shows each suggestion with the calls it came from and changes nothing by itself', async () => {
		mocks.request.mockResolvedValue({ suggestions: [faqSuggestion] })
		const { apply } = renderSection()
		expect(
			await screen.findByDisplayValue('Do you have a kids menu?'),
		).toBeTruthy()
		expect(screen.getByText('Asked 9 times')).toBeTruthy()
		const links = [...document.querySelectorAll('a')].map((link) =>
			link.getAttribute('href'),
		)
		expect(links).toEqual([
			'/acme/phone-agent/calls?call=call_1',
			'/acme/phone-agent/calls?call=call_2',
		])
		expect(screen.getByText('Nothing changes until you approve.')).toBeTruthy()
		expect(apply).not.toHaveBeenCalled()
		expect(mocks.request).toHaveBeenCalledTimes(1)
	})

	it('approves an edited suggestion: applies it to Knowledge, then records the decision', async () => {
		const user = userEvent.setup()
		mocks.request.mockImplementation(async (path: string) =>
			path === '/suggestions'
				? { suggestions: [faqSuggestion] }
				: { success: true },
		)
		const { apply } = renderSection()
		apply.mockReturnValue({ ok: true })
		const answer = await screen.findByLabelText('Answer')
		await user.type(answer, 'Yes, for children 12 and under.')
		await user.click(screen.getByRole('button', { name: /Approve/ }))

		await waitFor(() =>
			expect(apply).toHaveBeenCalledWith({
				intent: 'apply-suggestion',
				suggestionId: 'sugg_1',
				suggestion: {
					kind: 'faq',
					payload: {
						question: 'Do you have a kids menu?',
						answer: 'Yes, for children 12 and under.',
						askedCount: 9,
					},
				},
			}),
		)
		await waitFor(() =>
			expect(mocks.request).toHaveBeenCalledWith('/suggestions/sugg_1', {
				method: 'PATCH',
				body: JSON.stringify({
					status: 'approved',
					edited: {
						kind: 'faq',
						payload: {
							question: 'Do you have a kids menu?',
							answer: 'Yes, for children 12 and under.',
							askedCount: 9,
						},
					},
				}),
			}),
		)
		await waitFor(() =>
			expect(screen.queryByDisplayValue('Do you have a kids menu?')).toBeNull(),
		)
	})

	it('does not record a decision when Knowledge refuses the text', async () => {
		const user = userEvent.setup()
		mocks.request.mockResolvedValue({ suggestions: [faqSuggestion] })
		const { apply } = renderSection()
		apply.mockReturnValue({ ok: false, fieldErrors: { answer: 'required' } })
		await screen.findByLabelText('Answer')
		await user.click(screen.getByRole('button', { name: /Approve/ }))
		expect(await screen.findByRole('alert')).toHaveTextContent(
			'Write an answer before approving.',
		)
		// Only the list was fetched: no PATCH, and the suggestion is still there.
		expect(mocks.request).toHaveBeenCalledTimes(1)
		expect(screen.getByDisplayValue('Do you have a kids menu?')).toBeTruthy()
	})

	it('rejects a suggestion without touching Knowledge', async () => {
		const user = userEvent.setup()
		mocks.request.mockImplementation(async (path: string) =>
			path === '/suggestions'
				? { suggestions: [faqSuggestion] }
				: { success: true },
		)
		const { apply } = renderSection()
		await screen.findByLabelText('Answer')
		await user.click(screen.getByRole('button', { name: 'Reject' }))
		await waitFor(() =>
			expect(mocks.request).toHaveBeenCalledWith('/suggestions/sugg_1', {
				method: 'PATCH',
				body: JSON.stringify({ status: 'rejected' }),
			}),
		)
		expect(apply).not.toHaveBeenCalled()
	})

	it('shows a member without the edit permission the suggestions but no decisions', async () => {
		mocks.request.mockResolvedValue({ suggestions: [faqSuggestion] })
		renderSection(false)
		await screen.findByDisplayValue('Do you have a kids menu?')
		expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull()
		expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull()
		expect(
			screen.getByText('Ask an administrator to approve suggestions.'),
		).toBeTruthy()
	})

	it('keeps the card when the decision cannot be saved', async () => {
		const user = userEvent.setup()
		mocks.request.mockImplementation(async (path: string) => {
			if (path === '/suggestions') return { suggestions: [faqSuggestion] }
			throw new Error('down')
		})
		renderSection()
		await screen.findByLabelText('Answer')
		await user.click(screen.getByRole('button', { name: 'Reject' }))
		expect(await screen.findByRole('alert')).toBeTruthy()
		expect(screen.getByDisplayValue('Do you have a kids menu?')).toBeTruthy()
	})
})
