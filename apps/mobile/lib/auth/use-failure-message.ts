import { useLingui } from '@lingui/react/macro'
import { useCallback } from 'react'
import { type AuthFlowError } from './recovery'

/**
 * Words for what can go wrong on the code and password reset screens (#346).
 * Kind by kind, never naming an account: a wrong code, an expired code, no
 * connection, too many tries and a failure on our side each read differently
 * so the person knows what to do next.
 */
export function useFailureMessage() {
	const { t } = useLingui()
	return useCallback(
		(failure: AuthFlowError): string => {
			switch (failure.kind) {
				case 'invalid_code':
					return t`That code isn't right. Check it and try again.`
				case 'code_expired':
					return t`That code has expired. Ask for a new one.`
				case 'offline':
					return t`You're offline. Check your connection and try again.`
				case 'rate_limited':
					return t`Too many tries. Wait a minute and try again.`
				case 'invalid_email':
					return t`Enter a valid email address.`
				case 'unavailable':
					return t`Something went wrong on our side. Please try again.`
			}
		},
		[t],
	)
}
