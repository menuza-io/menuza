import { type ApiResponse } from '@repo/types'
import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * What can go wrong on the verify-email, verify-code and forgot-password
 * screens (#346), as the server and the network report it. The screens turn a
 * kind into words; nothing here names an account, so no failure tells an
 * address with an account from one without.
 */
export type AuthFailureKind =
	| 'invalid_code'
	| 'code_expired'
	| 'offline'
	| 'rate_limited'
	| 'invalid_email'
	| 'unavailable'

export class AuthFlowError extends Error {
	constructor(
		readonly kind: AuthFailureKind,
		message?: string,
		/** Seconds until another try, when the server said. */
		readonly retryAfterSeconds?: number,
	) {
		super(message ?? kind)
		this.name = 'AuthFlowError'
	}
}

/** A request that never reached the server: no connection, a timeout, no route. */
function isOffline(response: Pick<ApiResponse, 'error' | 'status'>): boolean {
	return (
		response.status === 0 ||
		response.error === 'network' ||
		response.error === 'network_error' ||
		response.error === 'timeout'
	)
}

/** Reads a failed API answer into one of the kinds above. */
export function failureFromResponse(
	response: Pick<ApiResponse, 'error' | 'message' | 'status'>,
): AuthFlowError {
	if (isOffline(response)) return new AuthFlowError('offline')
	if (response.status === 429 || response.error === 'rate_limit_exceeded') {
		return new AuthFlowError('rate_limited', undefined, RESEND_COOLDOWN_SECONDS)
	}
	if (response.error === 'code_expired')
		return new AuthFlowError('code_expired')
	if (response.error === 'invalid_code')
		return new AuthFlowError('invalid_code')
	if (response.error === 'validation_failed') {
		return new AuthFlowError('invalid_email')
	}
	return new AuthFlowError('unavailable', response.message)
}

/** The server allows one code a minute per address; the button waits as long. */
export const RESEND_COOLDOWN_SECONDS = 60

/** Whole seconds until `readyAt` (ms), never negative; 0 when there is no wait. */
export function secondsUntil(readyAt: number | null, now: number): number {
	if (readyAt === null) return 0
	return Math.max(0, Math.ceil((readyAt - now) / 1000))
}

/**
 * A resend button's wait. `start()` begins a new wait (60 s by default);
 * `secondsLeft` counts down each second and `ready` is true once it reaches 0.
 */
export function useResendCooldown(now: () => number = Date.now) {
	const [readyAt, setReadyAt] = useState<number | null>(null)
	const [secondsLeft, setSecondsLeft] = useState(0)
	const nowRef = useRef(now)
	nowRef.current = now

	useEffect(() => {
		if (readyAt === null) {
			setSecondsLeft(0)
			return
		}
		const tick = () => {
			const left = secondsUntil(readyAt, nowRef.current())
			setSecondsLeft(left)
			if (left === 0) setReadyAt(null)
		}
		tick()
		const timer = setInterval(tick, 1000)
		return () => clearInterval(timer)
	}, [readyAt])

	const start = useCallback((seconds: number = RESEND_COOLDOWN_SECONDS) => {
		setReadyAt(nowRef.current() + seconds * 1000)
	}, [])

	return { secondsLeft, ready: secondsLeft === 0, start }
}
