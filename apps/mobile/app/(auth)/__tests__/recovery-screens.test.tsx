import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import {
	fireEvent,
	render,
	screen,
	waitFor,
} from '@testing-library/react-native'
import { router } from 'expo-router'
import React from 'react'
import { jwtAuthApi } from '../../../lib/api'
import ForgotPasswordScreen from '../forgot-password'
import VerifyCodeScreen from '../verify-code'
import VerifyEmailScreen from '../verify-email'

let mockParams: Record<string, string | undefined> = {}

jest.mock('expo-router', () => ({
	router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
	useLocalSearchParams: () => mockParams,
	useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}))
// The global jest setup renders the UI kit as bare host elements; these screens
// are about their text and presses, so give them real touchables and text.
jest.mock('../../../components/ui', () => {
	const { View, Text, TextInput, TouchableOpacity } = require('react-native')
	type Props = {
		children?: React.ReactNode
		onPress?: () => void
		disabled?: boolean
		error?: boolean
		[key: string]: unknown
	}
	return {
		Screen: ({ children }: Props) => <View>{children}</View>,
		Input: ({ error: _error, ...props }: Props) => <TextInput {...props} />,
		Button: ({ children, onPress, disabled }: Props) => (
			<TouchableOpacity
				onPress={disabled ? undefined : onPress}
				disabled={disabled}
				accessibilityRole="button"
				accessibilityState={{ disabled: !!disabled }}
			>
				<Text>{children}</Text>
			</TouchableOpacity>
		),
		ErrorText: ({ children }: Props) => <Text>{children}</Text>,
		LoadingOverlay: () => null,
	}
})
jest.mock('../../../lib/api', () => ({
	jwtAuthApi: {
		verify: jest.fn(),
		resendCode: jest.fn(),
		forgotPassword: jest.fn(),
	},
}))
jest.mock('../../../lib/navigation', () => ({
	navigateToSignIn: jest.fn(),
}))
jest.mock('../../../lib/haptics/haptic-utils', () => ({
	triggerSuccessHaptic: jest.fn(async () => {}),
	triggerErrorHaptic: jest.fn(async () => {}),
}))
jest.mock('../../../lib/keyboard/keyboard-utils', () => ({
	dismissKeyboard: jest.fn(),
}))

const api = jwtAuthApi as unknown as {
	verify: jest.Mock
	resendCode: jest.Mock
	forgotPassword: jest.Mock
}

function renderScreen(element: React.ReactElement) {
	i18n.load('en', {})
	i18n.activate('en')
	return render(<I18nProvider i18n={i18n}>{element}</I18nProvider>)
}

beforeEach(() => {
	jest.clearAllMocks()
	mockParams = {}
})

describe('verify-code screen (#346)', () => {
	beforeEach(() => {
		mockParams = { email: 'sam@example.com' }
	})

	it('a real code verifies the account and moves on to finishing it', async () => {
		api.verify.mockResolvedValue({ success: true, status: 200 })
		renderScreen(<VerifyCodeScreen />)
		fireEvent.changeText(screen.getByLabelText('Verification code'), 'abc123')
		fireEvent.press(screen.getByText('Verify Code'))

		await waitFor(() =>
			expect(router.push).toHaveBeenCalledWith(
				expect.objectContaining({
					pathname: '/(auth)/onboarding',
					params: expect.objectContaining({
						email: 'sam@example.com',
						verified: 'true',
					}),
				}),
			),
		)
		expect(api.verify).toHaveBeenCalledWith(
			expect.objectContaining({
				code: 'ABC123',
				type: 'onboarding',
				target: 'sam@example.com',
			}),
		)
	})

	it('a wrong code shows an error and does not move on', async () => {
		api.verify.mockResolvedValue({
			success: false,
			error: 'invalid_code',
			message: 'Invalid code',
			status: 400,
		})
		renderScreen(<VerifyCodeScreen />)
		fireEvent.changeText(screen.getByLabelText('Verification code'), 'ZZZZZZ')
		fireEvent.press(screen.getByText('Verify Code'))

		expect(
			await screen.findByText("That code isn't right. Check it and try again."),
		).toBeTruthy()
		expect(router.push).not.toHaveBeenCalled()
	})

	it('an expired code says it expired', async () => {
		api.verify.mockResolvedValue({
			success: false,
			error: 'code_expired',
			status: 400,
		})
		renderScreen(<VerifyCodeScreen />)
		fireEvent.changeText(screen.getByLabelText('Verification code'), 'ABC123')
		fireEvent.press(screen.getByText('Verify Code'))
		expect(
			await screen.findByText('That code has expired. Ask for a new one.'),
		).toBeTruthy()
		expect(router.push).not.toHaveBeenCalled()
	})

	it('offline shows a clear message', async () => {
		api.verify.mockResolvedValue({
			success: false,
			error: 'network_error',
			status: 0,
		})
		renderScreen(<VerifyCodeScreen />)
		fireEvent.changeText(screen.getByLabelText('Verification code'), 'ABC123')
		fireEvent.press(screen.getByText('Verify Code'))
		expect(
			await screen.findByText(
				"You're offline. Check your connection and try again.",
			),
		).toBeTruthy()
	})

	it('resend sends a new code, then waits a minute', async () => {
		api.resendCode.mockResolvedValue({
			success: true,
			data: { resendAvailableInSeconds: 60 },
			status: 200,
		})
		renderScreen(<VerifyCodeScreen />)
		fireEvent.press(screen.getByText('Resend code'))
		await waitFor(() =>
			expect(api.resendCode).toHaveBeenCalledWith({
				email: 'sam@example.com',
				type: 'onboarding',
			}),
		)
		expect(
			await screen.findByText("We've sent a new code to your email."),
		).toBeTruthy()
		expect(screen.getByText('Resend code in 60s')).toBeTruthy()
		// A second tap inside the minute never reaches the server.
		fireEvent.press(screen.getByText('Resend code in 60s'))
		expect(api.resendCode).toHaveBeenCalledTimes(1)
	})
})

describe('verify-email screen (#346)', () => {
	it('checks the code from the link and moves on only after the server verifies it', async () => {
		mockParams = { email: 'sam@example.com', token: 'abc123' }
		api.verify.mockResolvedValue({ success: true, status: 200 })
		renderScreen(<VerifyEmailScreen />)
		await waitFor(() =>
			expect(router.push).toHaveBeenCalledWith(
				expect.objectContaining({ pathname: '/(auth)/onboarding' }),
			),
		)
		expect(api.verify).toHaveBeenCalledWith(
			expect.objectContaining({ code: 'ABC123', target: 'sam@example.com' }),
		)
	})

	it('a wrong code in the link shows the error and leaves the account unverified', async () => {
		mockParams = { email: 'sam@example.com', token: 'nope' }
		api.verify.mockResolvedValue({
			success: false,
			error: 'invalid_code',
			status: 400,
		})
		renderScreen(<VerifyEmailScreen />)
		expect(
			await screen.findByText("That code isn't right. Check it and try again."),
		).toBeTruthy()
		expect(router.push).not.toHaveBeenCalled()
		expect(api.verify).toHaveBeenCalledTimes(1)
	})

	it('resends the verification code through the real endpoint', async () => {
		mockParams = { email: 'sam@example.com' }
		api.resendCode.mockResolvedValue({
			success: true,
			data: { resendAvailableInSeconds: 60 },
			status: 200,
		})
		renderScreen(<VerifyEmailScreen />)
		fireEvent.press(screen.getByText('Resend verification email'))
		await waitFor(() => expect(api.resendCode).toHaveBeenCalledTimes(1))
	})
})

describe('forgot-password screen (#346)', () => {
	it('sends the reset email and confirms in words that name no account', async () => {
		api.forgotPassword.mockResolvedValue({
			success: true,
			data: { requested: true, resendAvailableInSeconds: 60 },
			status: 200,
		})
		renderScreen(<ForgotPasswordScreen />)
		const input = screen.getByPlaceholderText('m@example.com')
		fireEvent.changeText(input, 'sam@example.com')
		fireEvent(input, 'blur')
		await waitFor(() =>
			expect(
				screen.getByRole('button', { name: 'Send reset link' }),
			).toBeEnabled(),
		)
		fireEvent.press(screen.getByText('Send reset link'))

		await waitFor(() =>
			expect(api.forgotPassword).toHaveBeenCalledWith('sam@example.com'),
		)
		expect(await screen.findByTestId('forgot-password-sent')).toBeTruthy()
		expect(
			screen.getByText(/If an account exists for sam@example.com/),
		).toBeTruthy()
		expect(screen.getByText('Send again in 60s')).toBeTruthy()
	})

	it('offline: a clear message and no confirmation', async () => {
		api.forgotPassword.mockResolvedValue({
			success: false,
			error: 'network_error',
			status: 0,
		})
		renderScreen(<ForgotPasswordScreen />)
		const input = screen.getByPlaceholderText('m@example.com')
		fireEvent.changeText(input, 'sam@example.com')
		fireEvent(input, 'blur')
		await waitFor(() =>
			expect(
				screen.getByRole('button', { name: 'Send reset link' }),
			).toBeEnabled(),
		)
		fireEvent.press(screen.getByText('Send reset link'))
		expect(
			await screen.findByText(
				"You're offline. Check your connection and try again.",
			),
		).toBeTruthy()
		expect(screen.queryByTestId('forgot-password-sent')).toBeNull()
	})
})
