// @vitest-environment jsdom

import { cleanup, fireEvent, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { renderStaff } from '#tests/staff-render.tsx'
import { LoyaltyAudienceField } from './loyalty-audience-field.tsx'

afterEach(cleanup)

describe('LoyaltyAudienceField', () => {
	it('prefills the inputs and marks the control as rendered', () => {
		const { container } = renderStaff(
			<LoyaltyAudienceField
				tiers={[{ id: 't1', name: 'Silver' }]}
				defaults={{ tierId: 't1', minBalance: 5 }}
			/>,
		)
		expect(
			(screen.getByLabelText('Minimum balance') as HTMLInputElement).value,
		).toBe('5')
		expect(
			container.querySelector<HTMLInputElement>('[name=loyaltyAudience]')
				?.value,
		).toBe('1')
		expect(
			container.querySelector<HTMLInputElement>('[name=loyaltyTierId]')?.value,
		).toBe('t1')
	})

	it('keeps a saved tier visible when the tier list failed to load', () => {
		const { container } = renderStaff(
			<LoyaltyAudienceField tiers={[]} defaults={{ tierId: 't9' }} editing />,
		)
		expect(screen.getByText('Saved tier')).toBeTruthy()
		expect(
			container.querySelector<HTMLInputElement>('[name=loyaltyTierId]')?.value,
		).toBe('t9')
		expect(
			container.querySelector<HTMLInputElement>('[name=loyaltyInitial]')?.value,
		).toBe(JSON.stringify({ tierId: 't9' }))
	})

	it('offers to remove an unreadable saved rule', () => {
		renderStaff(<LoyaltyAudienceField tiers={[]} unreadable editing />)
		expect(screen.getByRole('alert')).toBeTruthy()
		expect(
			screen.getByLabelText('Remove the saved loyalty audience'),
		).toBeTruthy()
	})

	it('keeps the unchanged baseline from what it mounted with, not later props', () => {
		function Harness() {
			const [rule, setRule] = useState<{ tierId: string } | null>(null)
			return (
				<>
					<button onClick={() => setRule({ tierId: 't1' })}>reload</button>
					<LoyaltyAudienceField tiers={[]} defaults={rule} editing />
				</>
			)
		}
		const { container } = renderStaff(<Harness />)
		fireEvent.click(screen.getByText('reload'))
		expect(
			container.querySelector<HTMLInputElement>('[name=loyaltyInitial]')?.value,
		).toBe('null')
	})
})
