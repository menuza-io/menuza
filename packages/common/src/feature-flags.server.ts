import {
	getRawFeatureFlag,
	getStoredFeatureFlag,
	isModuleOverride,
} from './feature-flag-store.server.ts'
import { isRegisteredModuleFlag } from './modules.ts'
import { resolveModuleFlag } from './modules.server.ts'

export { getRawFeatureFlag }

/**
 * Reads a feature flag: the user row, else the organization row, else the
 * system row.
 *
 * A flag that belongs to a module (`modules.ts`) is resolved through the
 * module rules (#127) unless an Admin override is set (any user or
 * organization row, or a system row that is `true`): the organization's own
 * switch counts while its plan includes the module. Anything else returns what
 * is stored, as it always did, and every other flag key is never touched.
 */
export async function getFeatureFlag(
	key: string,
	{ organizationId, userId }: { organizationId?: string; userId?: string },
) {
	const stored = await getStoredFeatureFlag(key, { organizationId, userId })
	if (!organizationId || !isRegisteredModuleFlag(key)) {
		return stored?.value ?? null
	}
	if (isModuleOverride(stored)) return stored!.value
	const resolved = await resolveModuleFlag(
		key,
		organizationId,
		new Date(),
		userId,
	)
	return resolved ?? stored?.value ?? null
}
