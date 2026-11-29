import { act, renderHook } from '@testing-library/react-native'
import {
	AuthFlowError,
	failureFromResponse,
	RESEND_COOLDOWN_SECONDS,
	secondsUntil,
	useResendCooldown,
} from '../recovery'

describe('failureFromResponse (#346)', () => {
	it.each([
		[{ error: 'invalid_code', status: 400 }, 'invalid_code'],
		[{ error: 'code_expired', status: 400 }, 'code_expired'],
		[{ error: 'network_error', status: 0 }, 'offline'],
		[{ error: 'network', status: 0 }, 'offline'],
		[{ error: 'timeout', status: 0 }, 'offline'],
		[{ error: 'rate_limit_exceeded', status: 429 }, 'rate_limited'],
		[{ error: 'http_error', status: 429 }, 'rate_limited'],
		[{ error: 'validation_failed', status: 400 }, 'invalid_email'],
		[{ error: 'internal_error', status: 500 }, 'unavailable'],
	] as const)('%j is %s', (response, kind) => {
		const failure = failureFromResponse(response)
		expect(failure).toBeInstanceOf(AuthFlowError)
		expect(failure.kind).toBe(kind)
	})

	it('asks for the full minute when the server rate-limits', () => {
		expect(
			failureFromResponse({ error: 'rate_limit_exceeded', status: 429 })
				.retryAfterSeconds,
		).toBe(RESEND_COOLDOWN_SECONDS)
	})
})

describe('secondsUntil', () => {
	it('counts whole seconds up, never below zero', () => {
		expect(secondsUntil(null, 1000)).toBe(0)
		expect(secondsUntil(61_000, 1000)).toBe(60)
		expect(secondsUntil(1_500, 1000)).toBe(1)
		expect(secondsUntil(500, 1000)).toBe(0)
	})
})

describe('useResendCooldown', () => {
	beforeEach(() => jest.useFakeTimers())
	afterEach(() => jest.useRealTimers())

	it('is ready at first, waits a minute after start and is ready again after', () => {
		let clock = 1_000_000
		const { result } = renderHook(() => useResendCooldown(() => clock))
		expect(result.current.ready).toBe(true)

		act(() => result.current.start())
		expect(result.current.secondsLeft).toBe(60)
		expect(result.current.ready).toBe(false)

		clock += 30_000
		act(() => {
			jest.advanceTimersByTime(1000)
		})
		expect(result.current.secondsLeft).toBe(30)

		clock += 31_000
		act(() => {
			jest.advanceTimersByTime(1000)
		})
		expect(result.current.secondsLeft).toBe(0)
		expect(result.current.ready).toBe(true)
	})
})
