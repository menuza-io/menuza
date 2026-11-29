import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { fireEvent, render, screen } from '@testing-library/react-native'
import React from 'react'
import { Text } from 'react-native'
import { UpdateGate } from '../update-gate'

const mockUpdate = {
	state: { kind: 'none' } as
		| { kind: 'none' }
		| { kind: 'available' | 'required'; message: string | null },
	storeUrl: 'https://apps.apple.com/app/id1' as string | null,
	deferred: false,
	dismiss: jest.fn(),
	openStore: jest.fn(),
}

jest.mock('../../../lib/updates/app-update', () => ({
	useAppUpdate: () => mockUpdate,
}))
jest.mock('../../ui', () => {
	const { Pressable, Text: RNText, View } = require('react-native')
	return {
		Screen: ({ children }: { children: React.ReactNode }) => (
			<View>{children}</View>
		),
		Button: ({
			children,
			onPress,
			testID,
		}: {
			children: React.ReactNode
			onPress: () => void
			testID?: string
		}) => (
			<Pressable onPress={onPress} testID={testID} accessibilityRole="button">
				<RNText>{children}</RNText>
			</Pressable>
		),
	}
})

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
	mockUpdate.storeUrl = 'https://apps.apple.com/app/id1'
})

describe('UpdateGate (#299)', () => {
	it('shows only the app when no update is asked for', () => {
		renderGate()
		expect(screen.getByText('the app')).toBeTruthy()
		expect(screen.queryByTestId('update-banner')).toBeNull()
		expect(screen.queryByTestId('update-required')).toBeNull()
	})

	it('shows a dismissable banner with an Update button below the recommended version', () => {
		mockUpdate.state = { kind: 'available', message: 'Fixes order alerts.' }
		renderGate()
		expect(screen.getByText('the app')).toBeTruthy()
		expect(screen.getByText('Fixes order alerts.')).toBeTruthy()
		fireEvent.press(screen.getByTestId('update-banner-update'))
		expect(mockUpdate.openStore).toHaveBeenCalledTimes(1)
		fireEvent.press(screen.getByTestId('update-banner-dismiss'))
		expect(mockUpdate.dismiss).toHaveBeenCalledTimes(1)
	})

	it('blocks use below the minimum with a working Update button, the app kept mounted beneath', () => {
		mockUpdate.state = { kind: 'required', message: null }
		renderGate()
		expect(screen.getByTestId('update-required')).toBeTruthy()
		expect(screen.getByText('Please update the app')).toBeTruthy()
		expect(screen.getByText('the app')).toBeTruthy()
		fireEvent.press(screen.getByTestId('update-now'))
		expect(mockUpdate.openStore).toHaveBeenCalledTimes(1)
	})

	it('says to open the store when no link is known, never a dead button', () => {
		mockUpdate.state = { kind: 'required', message: null }
		mockUpdate.storeUrl = null
		renderGate()
		expect(screen.queryByTestId('update-now')).toBeNull()
		expect(screen.getByText(/Open the App Store or Google Play/)).toBeTruthy()
	})
})
