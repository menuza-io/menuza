// @vitest-environment jsdom

import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PhoneCallsError } from '#app/hooks/use-phone-calls.ts'
import { type CallReview } from './call-data.ts'
import { CallReviewPanel, ReviewWeekSummary } from './call-review-panel.tsx'

const transcript = [
	{ role: 'caller' as const, text: 'Do you have gluten free pasta?', at: 3 },
	{ role: 'agent' as const, text: 'No, sorry.', at: 8 },
]

const saved = (overrides: Partial<CallReview> = {}): CallReview => ({
	id: 'review_1',
	verdict: 'needs_improvement',
	reasons: ['wrong_or_missing_answer'],
	note: 'We do have it',
	transcriptOffset: 1,
	mine: true,
	updatedAt: '2026-11-28T10:00:00.000Z',
	...overrides,
})

function Harness({
	request,
	canUpdate = true,
	reviews = [],
	onChanged = () => {},
}: {
	request: (path: string, init?: RequestInit) => Promise<unknown>
	canUpdate?: boolean
	reviews?: CallReview[]
	onChanged?: (review: CallReview | null) => void
}) {
	const [line, setLine] = useState<number | null>(1)
	return (
		<I18nProvider i18n={i18n}>
			<CallReviewPanel
				callId="call_1"
				reviews={reviews}
				canUpdate={canUpdate}
				request={request}
				transcript={transcript}
				referenceLine={line}
				onReferenceLine={setLine}
				onChanged={onChanged}
			/>
		</I18nProvider>
	)
}

describe('CallReviewPanel', () => {
	beforeEach(() => {
		i18n.loadAndActivate({ locale: 'en', messages: {} })
	})
	afterEach(() => cleanup())

	it('saves Needs improvement with reasons, a note and the chosen line', async () => {
		const user = userEvent.setup()
		const onChanged = vi.fn()
		const request = vi.fn().mockResolvedValue({ review: saved() })
		render(<Harness request={request} onChanged={onChanged} />)

		await user.click(screen.getByRole('button', { name: 'Needs improvement' }))
		const save = screen.getByRole('button', { name: 'Save review' })
		// A reason is required before it can be saved.
		expect(save).toBeDisabled()
		await user.click(screen.getByRole('checkbox', { name: /Wrong or missing/ }))
		await user.type(screen.getByLabelText('Note (optional)'), 'We do have it')
		expect(save).toBeEnabled()
		await user.click(save)

		await waitFor(() => expect(onChanged).toHaveBeenCalledWith(saved()))
		expect(request).toHaveBeenCalledWith('/call_1/review', {
			method: 'PUT',
			body: JSON.stringify({
				verdict: 'needs_improvement',
				reasons: ['wrong_or_missing_answer'],
				note: 'We do have it',
				transcriptOffset: 1,
			}),
		})
	})

	it('keeps the choices when saving fails', async () => {
		const user = userEvent.setup()
		const request = vi
			.fn()
			.mockRejectedValue(
				new PhoneCallsError('Call history is unavailable', 503),
			)
		render(<Harness request={request} />)
		await user.click(screen.getByRole('button', { name: 'Needs improvement' }))
		await user.click(screen.getByRole('checkbox', { name: /Order mistake/ }))
		await user.type(screen.getByLabelText('Note (optional)'), 'Wrong size')
		await user.click(screen.getByRole('button', { name: 'Save review' }))

		expect(await screen.findByRole('alert')).toHaveTextContent(
			'Call history is unavailable',
		)
		expect(
			screen.getByRole('checkbox', { name: /Order mistake/ }),
		).toBeChecked()
		expect(screen.getByLabelText('Note (optional)')).toHaveValue('Wrong size')
		expect(screen.getByRole('button', { name: 'Save review' })).toBeEnabled()
	})

	it('edits an existing review and can withdraw it', async () => {
		const user = userEvent.setup()
		const onChanged = vi.fn()
		const request = vi
			.fn()
			.mockResolvedValueOnce({
				review: saved({
					verdict: 'good',
					reasons: [],
					note: null,
					transcriptOffset: null,
				}),
			})
			.mockResolvedValueOnce({ success: true })
		render(
			<Harness request={request} reviews={[saved()]} onChanged={onChanged} />,
		)
		expect(screen.getByLabelText('Note (optional)')).toHaveValue(
			'We do have it',
		)
		await user.click(screen.getByRole('button', { name: 'Good' }))
		await user.click(screen.getByRole('button', { name: 'Save review' }))
		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
		expect(
			JSON.parse((request.mock.calls[0]![1] as RequestInit).body as string),
		).toEqual({
			verdict: 'good',
			reasons: [],
			note: null,
			transcriptOffset: null,
		})
		await user.click(screen.getByRole('button', { name: 'Remove my review' }))
		await waitFor(() => expect(onChanged).toHaveBeenLastCalledWith(null))
		expect(request).toHaveBeenLastCalledWith('/call_1/review', {
			method: 'DELETE',
		})
	})

	it('shows a read-only member the reviews without controls', () => {
		render(
			<Harness
				request={vi.fn()}
				canUpdate={false}
				reviews={[saved({ mine: false, id: 'r2' })]}
			/>,
		)
		expect(screen.queryByRole('button', { name: 'Save review' })).toBeNull()
		expect(screen.getByText('A teammate')).toBeInTheDocument()
		expect(screen.getByText('We do have it')).toBeInTheDocument()
	})
})

describe('ReviewWeekSummary', () => {
	beforeEach(() => {
		i18n.loadAndActivate({ locale: 'en', messages: {} })
	})
	afterEach(() => cleanup())

	it('says how many calls were marked this week and the most common reason', async () => {
		const request = vi.fn().mockResolvedValue({
			days: 7,
			needsImprovement: 6,
			good: 2,
			byReason: { wrong_or_missing_answer: 3, other: 1 },
		})
		render(
			<I18nProvider i18n={i18n}>
				<ReviewWeekSummary request={request} revision={0} />
			</I18nProvider>,
		)
		expect(
			await screen.findByText(
				'6 calls marked for improvement this week, 3 about wrong or missing answer.',
			),
		).toBeInTheDocument()
		expect(request).toHaveBeenCalledWith('/review-stats?days=7', {
			signal: expect.any(AbortSignal),
		})
	})

	it('renders nothing when no call was marked or the count cannot be read', async () => {
		const quiet = render(
			<I18nProvider i18n={i18n}>
				<ReviewWeekSummary
					request={vi.fn().mockResolvedValue({
						days: 7,
						needsImprovement: 0,
						good: 4,
						byReason: {},
					})}
					revision={0}
				/>
			</I18nProvider>,
		)
		await waitFor(() => expect(quiet.container).toBeEmptyDOMElement())
		cleanup()
		const broken = render(
			<I18nProvider i18n={i18n}>
				<ReviewWeekSummary
					request={vi.fn().mockRejectedValue(new Error('down'))}
					revision={0}
				/>
			</I18nProvider>,
		)
		await waitFor(() => expect(broken.container).toBeEmptyDOMElement())
	})
})
