import { ENV } from 'varlock/env'
import { isEmailSwitchOn } from '@repo/staffing'
import { getNodeRegion } from './region.ts'
import { syncEnvFromProcess } from './secrets.ts'

function live(name: 'PUSH_ENABLED' | 'PUSH_KSA_APPROVED'): unknown {
	syncEnvFromProcess()
	// The live environment is read on every call so the switch works without a
	// restart (the varlock snapshot never forgets a key that was later unset).
	return typeof process !== 'undefined' && process.env
		? process.env[name]
		: (ENV as Record<string, unknown>)[name]
}

/**
 * Customer push on this node. `PUSH_ENABLED=false` (also `0`, `off`, `no`,
 * `disabled`) is the kill switch: no device is registered and nothing is sent.
 * Unset means on.
 *
 * The KSA node stays off until `PUSH_KSA_APPROVED=true`. A push token is a
 * delivery address that Apple, Google and Expo (US services) can link to a
 * device, so sending to a KSA customer's phone needs legal sign-off first even
 * though the payload carries no personal data and the token stays in the
 * regional database.
 */
export function isPushEnabled(): boolean {
	if (!isEmailSwitchOn(live('PUSH_ENABLED'))) return false
	if (getNodeRegion() === 'ksa') {
		return (
			String(live('PUSH_KSA_APPROVED') ?? '')
				.trim()
				.toLowerCase() === 'true'
		)
	}
	return true
}
