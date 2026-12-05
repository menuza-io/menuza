import { ENV } from 'varlock/env'
import { getNodeRegion } from './region.ts'
import { syncEnvFromProcess } from './secrets.ts'

/**
 * Inbound text replies are off until `SMS_INBOUND_ENABLED` is `true` (also `1`,
 * `on`, `yes`) and only the US node ever handles them: KSA numbers belong to an
 * in-kingdom provider, and Twilio must not touch KSA customer data. The live
 * environment is read on every call so the switch needs no restart.
 */
export function isSmsInboundEnabled(): boolean {
	syncEnvFromProcess()
	const live =
		typeof process !== 'undefined' && process.env
			? process.env.SMS_INBOUND_ENABLED
			: (ENV as { SMS_INBOUND_ENABLED?: unknown }).SMS_INBOUND_ENABLED
	const on = ['true', '1', 'on', 'yes'].includes(
		String(live ?? '')
			.trim()
			.toLowerCase(),
	)
	if (!on) return false
	try {
		return getNodeRegion() === 'us'
	} catch {
		return false
	}
}
