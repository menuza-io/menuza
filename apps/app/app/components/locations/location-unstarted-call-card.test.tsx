// @vitest-environment jsdom
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderStaff } from '#tests/staff-render.tsx'
import { LocationUnstartedCallCard } from './location-unstarted-call-card.tsx'

const fake = vi.hoisted(() => ({
	loaderData: {} as Record<string, unknown>,
	submitted: [] as Array<Record<string, string>>,
	nextResult: null as Record<string, unknown> | null,
}))

vi.mock('react-router', async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>()
	return {
		...actual,
		useFetcher: () => {
			const [data, setData] = useState<Record<string, unknown> | undefined>()
			return {
				state: 'idle',
				data,
				load: async () => setData(fake.loaderData),
				submit: (fields: Record<string, string>) => {
					fake.submitted.push(fields)
					setData(fake.nextResult ?? { ok: true })
				},
			}
		},
	}
})

const view = (overrides: Record<string, unknown> = {}) => ({
	available: true,
	canEdit: true,
	enabled: false,
	phone: null,
	defaultPhone: '+14155550100',
	waitMinutes: 5,
	defaultWaitMinutes: 5,
	minWaitMinutes: 1,
	maxWaitMinutes: 60,
	...overrides,
})

describe('LocationUnstartedCallCard (#258)', () => {
	beforeEach(() => {
		fake.submitted = []
		fake.nextResult = null
	})

	it('shows nothing where the feature is not available', async () => {
		fake.loaderData = { available: false }
		renderStaff(<LocationUnstartedCallCard orgSlug="acme" locationId="loc1" />)
		await new Promise((resolve) => setTimeout(resolve, 20))
		expect(
			screen.queryByTestId('location-unstarted-call-card'),
		).not.toBeInTheDocument()
	})

	it('shows the switch, the location phone as the default number and the wait', async () => {
		fake.loaderData = view()
		renderStaff(<LocationUnstartedCallCard orgSlug="acme" locationId="loc1" />)
		expect(
			await screen.findByTestId('location-unstarted-call-card'),
		).toBeInTheDocument()
		expect(screen.getByRole('switch')).not.toBeChecked()
		expect(screen.getByLabelText('Number to ring')).toHaveAttribute(
			'placeholder',
			'+14155550100',
		)
		expect(
			screen.getByLabelText('Call when an order has not been started after'),
		).toHaveValue(5)
		expect(
			screen.getByText(
				/never says the guest's name, phone, address or what they ordered/,
			),
		).toBeInTheDocument()
	})

	it('saves the switch, number and wait, and can ring the number now', async () => {
		fake.loaderData = view()
		renderStaff(<LocationUnstartedCallCard orgSlug="acme" locationId="loc1" />)
		await screen.findByTestId('location-unstarted-call-card')
		fireEvent.click(screen.getByRole('switch'))
		fireEvent.change(screen.getByLabelText('Number to ring'), {
			target: { value: '650-555-0123' },
		})
		fireEvent.change(
			screen.getByLabelText('Call when an order has not been started after'),
			{ target: { value: '9' } },
		)
		fireEvent.click(screen.getByRole('button', { name: 'Save' }))
		expect(fake.submitted.at(-1)).toEqual({
			intent: 'save',
			enabled: 'true',
			phone: '650-555-0123',
			waitMinutes: '9',
		})
		fake.nextResult = { ok: true, called: true }
		fireEvent.click(screen.getByRole('button', { name: 'Call me now' }))
		expect(fake.submitted.at(-1)).toEqual({
			intent: 'call_me_now',
			phone: '650-555-0123',
		})
		await waitFor(() =>
			expect(screen.getByRole('status')).toHaveTextContent(/Calling you now/),
		)
	})

	it('says why a save failed', async () => {
		fake.loaderData = view()
		renderStaff(<LocationUnstartedCallCard orgSlug="acme" locationId="loc1" />)
		await screen.findByTestId('location-unstarted-call-card')
		fake.nextResult = { ok: false, error: 'invalid_phone' }
		fireEvent.click(screen.getByRole('button', { name: 'Save' }))
		await waitFor(() =>
			expect(screen.getByRole('alert')).toHaveTextContent(
				/US or Canadian number/,
			),
		)
	})

	it('is read only without the settings permission', async () => {
		fake.loaderData = view({ canEdit: false })
		renderStaff(<LocationUnstartedCallCard orgSlug="acme" locationId="loc1" />)
		await screen.findByTestId('location-unstarted-call-card')
		expect(screen.getByRole('switch')).toHaveAttribute('aria-disabled', 'true')
		expect(
			screen.queryByRole('button', { name: 'Save' }),
		).not.toBeInTheDocument()
		expect(
			screen.queryByRole('button', { name: 'Call me now' }),
		).not.toBeInTheDocument()
	})
})
