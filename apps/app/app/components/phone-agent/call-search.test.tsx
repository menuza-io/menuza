// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PhoneCallsError } from '#app/hooks/use-phone-calls.ts'
import { CallSearch, LearningSummaryCard } from './call-search.tsx'

const hit = (id: string, overrides: Record<string, unknown> = {}) => ({
	id,
	startedAt: '2026-11-20T18:00:00.000Z',
	outcome: 'resolved',
	scopeId: 'loc_a',
	callerPhone: '+12125551234',
	customerName: null,
	summary: null,
	snippet: 'Is your pasta gluten free?',
	turn: 2,
	...overrides,
})

function renderSearch(
	request: (path: string, init?: RequestInit) => Promise<unknown>,
) {
	const onOpenCall = vi.fn()
	render(
		<I18nProvider i18n={i18n}>
			<CallSearch
				request={request}
				scopeNames={{ loc_a: 'Downtown', loc_b: 'Airport' }}
				onOpenCall={onOpenCall}
			/>
		</I18nProvider>,
	)
	return { onOpenCall }
}

describe('CallSearch', () => {
	beforeEach(() => {
		i18n.loadAndActivate({ locale: 'en', messages: {} })
	})
	afterEach(() => cleanup())

	it('needs two letters, then searches the words with the chosen dates and opens a hit', async () => {
		const user = userEvent.setup()
		const request = vi
			.fn()
			.mockResolvedValue({ hits: [hit('call_1')], nextCursor: null })
		const { onOpenCall } = renderSearch(request)
		const search = screen.getByRole('button', { name: /Search/ })
		expect(search).toBeDisabled()
		await user.type(screen.getByLabelText('Search what was said'), 'gl')
		expect(search).toBeEnabled()
		await user.clear(screen.getByLabelText('Search what was said'))
		await user.type(screen.getByLabelText('Search what was said'), 'gluten')
		await user.type(screen.getByLabelText('From'), '2026-11-01')
		await user.click(search)

		await waitFor(() => expect(request).toHaveBeenCalledTimes(1))
		const url = new URL(`http://x${request.mock.calls[0]![0]}`)
		expect(url.pathname).toBe('/search')
		expect(url.searchParams.get('q')).toBe('gluten')
		expect(url.searchParams.get('from')).toBe('2026-11-01')
		expect(url.searchParams.has('outcome')).toBe(false)

		// The matched word is marked, the place is named, and a hit opens the call.
		const mark = await screen.findByText('gluten', { selector: 'mark' })
		expect(mark).toBeTruthy()
		expect(screen.getByText('Downtown')).toBeTruthy()
		await user.click(screen.getByRole('button', { name: /Resolved/ }))
		expect(onOpenCall).toHaveBeenCalledWith('call_1')
	})

	it('pages with the cursor and says when nothing matches', async () => {
		const user = userEvent.setup()
		const request = vi
			.fn()
			.mockResolvedValueOnce({ hits: [hit('call_1')], nextCursor: '1.abc' })
			.mockResolvedValueOnce({ hits: [hit('call_2')], nextCursor: null })
			.mockResolvedValueOnce({ hits: [], nextCursor: null })
		renderSearch(request)
		await user.type(screen.getByLabelText('Search what was said'), 'pasta')
		await user.click(screen.getByRole('button', { name: /Search/ }))
		await user.click(await screen.findByRole('button', { name: 'Load more' }))
		await waitFor(() => expect(request).toHaveBeenCalledTimes(2))
		expect(request.mock.calls[1]![0]).toContain('cursor=1.abc')
		expect(document.querySelectorAll('mark')).toHaveLength(2)

		await user.clear(screen.getByLabelText('Search what was said'))
		await user.type(screen.getByLabelText('Search what was said'), 'zzzz')
		await user.click(screen.getByRole('button', { name: /Search/ }))
		expect(await screen.findByText('No calls match that search.')).toBeTruthy()
	})

	it('shows an error and keeps the words typed', async () => {
		const user = userEvent.setup()
		renderSearch(
			vi.fn().mockRejectedValue(new PhoneCallsError('Slow down', 429)),
		)
		await user.type(screen.getByLabelText('Search what was said'), 'pasta')
		await user.click(screen.getByRole('button', { name: /Search/ }))
		expect(await screen.findByRole('alert')).toHaveTextContent('Slow down')
		expect(screen.getByLabelText('Search what was said')).toHaveValue('pasta')
	})
})

describe('LearningSummaryCard', () => {
	beforeEach(() => {
		i18n.loadAndActivate({ locale: 'en', messages: {} })
	})
	afterEach(() => cleanup())

	it('shows the week in numbers and the questions that need an answer', async () => {
		const request = vi.fn().mockResolvedValue({
			days: 7,
			answered: 31,
			resolvedWithoutStaff: 24,
			topUnanswered: [{ question: 'Do you have a kids menu?', askedCount: 9 }],
		})
		render(
			<I18nProvider i18n={i18n}>
				<LearningSummaryCard request={request} />
			</I18nProvider>,
		)
		expect(await screen.findByText('31')).toBeTruthy()
		expect(screen.getByText('24')).toBeTruthy()
		expect(screen.getByText('Do you have a kids menu?')).toBeTruthy()
	})

	it('renders nothing when it cannot be read', async () => {
		const { container } = render(
			<I18nProvider i18n={i18n}>
				<LearningSummaryCard
					request={vi.fn().mockRejectedValue(new Error('x'))}
				/>
			</I18nProvider>,
		)
		await waitFor(() => expect(container).toBeEmptyDOMElement())
	})
})
