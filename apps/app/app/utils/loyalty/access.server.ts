import { getFeatureFlag } from '@repo/common/feature-flags'
import { LOYALTY_FLAG_KEY } from '@repo/common/loyalty'

/**
 * Loyalty is behind `loyalty.enabled` (control-plane flag, default off, only a
 * literal `true` counts). A disabled organization gets a 404 from the page and
 * no browser token, so the regional routes cannot be reached from the App.
 */
export async function loyaltyEnabled(organizationId: string) {
	return (await getFeatureFlag(LOYALTY_FLAG_KEY, { organizationId })) === true
}
