import { act, renderHook } from '@testing-library/react-native'
import { jwtAuthApi } from '../../api'
import { AuthFlowError } from '../recovery'
import {
	useForgotPassword,
	useResendCode,
	verifyCode,
} from '../use-account-recovery'

jest.mock('../../api', () => ({
	jwtAuthApi: {
		verify: jest.fn(),
		resendCode: jest.fn(),
		forgotPassword: jest.fn(),
	},
}))

const api = jwtAuthApi as unknown as {
	verify: jest.Mock
	resendCode: jest.Mock
	forgotPassword: jest.Mock
}

beforeEach(() => {
	jest.clearAllMocks()
	jest.useFakeTimers()
})
afterEach(() => jest.useRealTimers())

describe('verifyCode (#346)', () => {
	const input = {
		code: 'ABC123',
		type: 'onboarding' as const,
		target: 'sam@example.com',
	}

	it('resolves only when the server says verified', async () => {
		api.verify.mockResolvedValue({ success: true, status: 200 })
		await expect(verifyCode(input)).resolves.toBeUndefined()
		expect(api.verify).toHaveBeenCalledWith(input)
	})

	it('a wrong code throws and never reads as verified', async () => {
		api.verify.mockResolvedValue({
			success: false,
			error: 'invalid_code',
			message: 'Invalid code',
			status: 400,
		})
		await expect(verifyCode(input)).rejects.toMatchObject({
			kind: 'invalid_code',
		})
	})

	it('an expired code says so', async () => {
		api.verify.mockResolvedValue({
			success: false,
			error: 'code_expired',
			status: 400,
		})
		await expect(verifyCode(input)).rejects.toMatchObject({
			kind: 'code_expired',
		})
	})

	it('no connection is its own failure', async () => {
		api.verify.mockResolvedValue({
			success: false,
			error: 'network_error',
			status: 0,
		})
		const failure = await verifyCode(input).catch((error) => error)
		expect(failure).toBeInstanceOf(AuthFlowError)
		expect(failure.kind).toBe('offline')
	})
})

describe('useResendCode', () => {
	it('sends the code, then waits a minute before another', async () => {
		api.resendCode.mockResolvedValue({
			success: true,
			data: { resendAvailableInSeconds: 60 },
			status: 200,
		})
		const { result } = renderHook(() => useResendCode('onboarding'))
		expect(result.current.canResend).toBe(true)

		let sent = false
		await act(async () => {
			sent = await result.current.resend('sam@example.com')
		})
		expect(sent).toBe(true)
		expect(api.resendCode).toHaveBeenCalledWith({
			email: 'sam@example.com',
			type: 'onboarding',
		})
		expect(result.current.canResend).toBe(false)
		expect(result.current.secondsLeft).toBe(60)

		// A second tap inside the minute never reaches the server.
		await act(async () => {
			expect(await result.current.resend('sam@example.com')).toBe(false)
		})
		expect(api.resendCode).toHaveBeenCalledTimes(1)

		act(() => {
			jest.advanceTimersByTime(61_000)
		})
		expect(result.current.canResend).toBe(true)
	})

	it("honours the server's own limit with a full wait and a message", async () => {
		api.resendCode.mockResolvedValue({
			success: false,
			error: 'rate_limit_exceeded',
			status: 429,
		})
		const { result } = renderHook(() => useResendCode('onboarding'))
		await act(async () => {
			await result.current.resend('sam@example.com')
		})
		expect(result.current.error?.kind).toBe('rate_limited')
		expect(result.current.canResend).toBe(false)
	})

	it('offline: a clear error and no wait', async () => {
		api.resendCode.mockResolvedValue({
			success: false,
			error: 'network_error',
			status: 0,
		})
		const { result } = renderHook(() => useResendCode('onboarding'))
		await act(async () => {
			await result.current.resend('sam@example.com')
		})
		expect(result.current.error?.kind).toBe('offline')
		expect(result.current.canResend).toBe(true)
	})
})

describe('useForgotPassword', () => {
	it('asks the server for the reset email and reports it as requested', async () => {
		api.forgotPassword.mockResolvedValue({
			success: true,
			data: { requested: true, resendAvailableInSeconds: 60 },
			status: 200,
		})
		const { result } = renderHook(() => useForgotPassword())
		await act(async () => {
			expect(await result.current.request('sam@example.com')).toBe(true)
		})
		expect(api.forgotPassword).toHaveBeenCalledWith('sam@example.com')
		expect(result.current.requestedFor).toBe('sam@example.com')
		expect(result.current.canSend).toBe(false)
		expect(result.current.secondsLeft).toBe(60)
	})

	it('shows no "requested" state when the request failed offline', async () => {
		api.forgotPassword.mockResolvedValue({
			success: false,
			error: 'network_error',
			status: 0,
		})
		const { result } = renderHook(() => useForgotPassword())
		await act(async () => {
			expect(await result.current.request('sam@example.com')).toBe(false)
		})
		expect(result.current.requestedFor).toBeNull()
		expect(result.current.error?.kind).toBe('offline')
	})
})
