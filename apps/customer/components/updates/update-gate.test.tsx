import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { fireEvent, render, screen } from '@testing-library/react-native'
import { Text } from 'react-native'
import { UpdateGate } from './update-gate'

const mockUpdate = {
	state: { kind: 'none' } as
		| { kind: 'none' }
		| { kind: 'available' | 'required'; message: string | null },
	storeUrl: 'https://apps.apple.com/app/brand/id7' as string | null,
	deferred: false,
	dismiss: jest.fn(),
	openStore: jest.fn(),
}

jest.mock('../../lib/updates/app-update', () => ({
	useAppUpdate: () => mockUpdate,
}))

function renderGate() {
	i18n.load('en', {})
	i18n.activate('en')
	return render(
		<I18nProvider i18n={i18n}>
			<UpdateGate>
				<Text>the app</Text>
			</UpdateGate>
		</I18nProvider>,
	)
}

beforeEach(() => {
	jest.clearAllMocks()
	mockUpdate.state = { kind: 'none' }
	mockUpdate.storeUrl = 'https://apps.apple.com/app/brand/id7'
})

describe('customer UpdateGate (#299)', () => {
	it('shows only the app when no update is asked for', () => {
		renderGate()
		expect(screen.getByText('the app')).toBeTruthy()
		expect(screen.queryByTestId('update-banner')).toBeNull()
		expect(screen.queryByTestId('update-required')).toBeNull()
	})

	it('shows a dismissable banner with an Update button', () => {
		mockUpdate.state = { kind: 'available', message: 'Booking fixes.' }
		renderGate()
		expect(screen.getByText('Booking fixes.')).toBeTruthy()
		fireEvent.press(screen.getByRole('link', { name: 'Update' }))
		expect(mockUpdate.openStore).toHaveBeenCalledTimes(1)
		fireEvent.press(screen.getByTestId('update-banner-dismiss'))
		expect(mockUpdate.dismiss).toHaveBeenCalledTimes(1)
	})

	it('blocks use below the minimum with a working Update button', () => {
		mockUpdate.state = { kind: 'required', message: null }
		renderGate()
		expect(screen.getByTestId('update-required')).toBeTruthy()
		expect(screen.getByText('Please update the app')).toBeTruthy()
		fireEvent.press(screen.getByTestId('update-now'))
		expect(mockUpdate.openStore).toHaveBeenCalledTimes(1)
	})

	it('without a store link it says where to update, with no dead button', () => {
		mockUpdate.state = { kind: 'required', message: null }
		mockUpdate.storeUrl = null
		renderGate()
		expect(screen.queryByTestId('update-now')).toBeNull()
		expect(screen.getByText(/Open the App Store or Google Play/)).toBeTruthy()
	})
})
