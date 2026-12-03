import { getFeatureFlag } from '@repo/common/feature-flags'

export async function isWebsiteFlagOn(organizationId: string, key: string) {
	const value = await getFeatureFlag(key, { organizationId })
	return value === true
}
