import { useCallback, useRef, useState } from 'react'
import { jwtAuthApi } from '../api'
import {
	AuthFlowError,
	failureFromResponse,
	RESEND_COOLDOWN_SECONDS,
	useResendCooldown,
} from './recovery'

/**
 * Sends the sign-up code or the password reset code again, with the resend
 * wait (#346). Resend is limited to once a minute: the server enforces it per
 * address, and the button here waits as long so a tap never has to fail.
 */
export function useResendCode(type: 'onboarding' | 'reset-password') {
	const cooldown = useResendCooldown()
	const [isSending, setIsSending] = useState(false)
	const [error, setError] = useState<AuthFlowError | null>(null)

	const resend = useCallback(
		async (email: string): Promise<boolean> => {
			if (isSending || !cooldown.ready) return false
			setIsSending(true)
			setError(null)
			try {
				const response = await jwtAuthApi.resendCode({ email, type })
				if (!response.success) {
					const failure = failureFromResponse(response)
					// The server's own limit: wait the minute it asks for.
					if (failure.kind === 'rate_limited') {
						cooldown.start(failure.retryAfterSeconds ?? RESEND_COOLDOWN_SECONDS)
					}
					setError(failure)
					return false
				}
				cooldown.start(response.data?.resendAvailableInSeconds)
				return true
			} finally {
				setIsSending(false)
			}
		},
		[cooldown, isSending, type],
	)

	return {
		resend,
		isSending,
		error,
		clearError: useCallback(() => setError(null), []),
		secondsLeft: cooldown.secondsLeft,
		canResend: cooldown.ready && !isSending,
	}
}

/**
 * Asks for a password reset email. The server answers the same for every
 * address, so `requested` only says the request was accepted; the screen words
 * it as "If an account exists..." and never confirms one.
 */
export function useForgotPassword() {
	const cooldown = useResendCooldown()
	const [isSending, setIsSending] = useState(false)
	const [requestedFor, setRequestedFor] = useState<string | null>(null)
	const [error, setError] = useState<AuthFlowError | null>(null)
	const generation = useRef(0)

	const request = useCallback(
		async (email: string): Promise<boolean> => {
			if (isSending) return false
			if (!cooldown.ready) {
				setError(
					new AuthFlowError(
						'rate_limited',
						'Too many requests',
						cooldown.secondsLeft,
					),
				)
				return false
			}
			const runId = ++generation.current
			setIsSending(true)
			setError(null)
			try {
				const response = await jwtAuthApi.forgotPassword(email)
				if (generation.current !== runId) return false
				if (!response.success) {
					const failure = failureFromResponse(response)
					if (failure.kind === 'rate_limited') {
						cooldown.start(failure.retryAfterSeconds ?? RESEND_COOLDOWN_SECONDS)
					}
					setError(failure)
					return false
				}
				setRequestedFor(email)
				cooldown.start(response.data?.resendAvailableInSeconds)
				return true
			} finally {
				if (generation.current === runId) {
					setIsSending(false)
				}
			}
		},
		[cooldown, isSending],
	)

	return {
		request,
		isSending,
		error,
		requestedFor,
		secondsLeft: cooldown.secondsLeft,
		canSend: cooldown.ready && !isSending,
		reset: useCallback(() => {
			generation.current += 1
			setIsSending(false)
			setRequestedFor(null)
			setError(null)
		}, []),
	}
}

/**
 * Checks a one-time code with the server. A wrong or expired code is an error
 * the caller must handle (this never resolves as if it had verified), so a
 * screen can only move on after a real success (#346).
 */
export async function verifyCode(input: {
	code: string
	type: 'onboarding' | 'reset-password'
	target: string
	redirectTo?: string
}): Promise<void> {
	const response = await jwtAuthApi.verify(input)
	if (!response.success) throw failureFromResponse(response)
}
