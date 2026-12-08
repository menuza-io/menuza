import { and, ConfigFlag, db, desc, eq } from '@repo/database'

async function getFlag(
	key: string,
	level: 'system' | 'organization' | 'user',
	organizationId?: string,
	userId?: string,
) {
	const conditions = [
		eq(ConfigFlag.key, key),
		eq(ConfigFlag.level, level),
		level === 'organization'
			? eq(ConfigFlag.organizationId, organizationId!)
			: undefined,
		level === 'user' ? eq(ConfigFlag.userId, userId!) : undefined,
	].filter(Boolean)
	const [flag] = await db
		.select({ value: ConfigFlag.value })
		.from(ConfigFlag)
		.where(and(...conditions))
		// The unique index (key, level, organization id, user id; a NULL id
		// counts as empty, migration 0027) allows one row per scope, but this
		// query does not filter every id column (a user flag matches any
		// organization id), so it can still match several rows. Pick the most
		// recently changed one deterministically instead of whatever row SQLite
		// returns first.
		.orderBy(desc(ConfigFlag.updatedAt), desc(ConfigFlag.id))
		.limit(1)
	if (!flag) return null

	return flag.value
}

export type StoredFlag = {
	value: unknown
	level: 'user' | 'organization' | 'system'
}

/**
 * The flag as stored, with the level it came from: the user row, else the
 * organization row, else the system row (`null` when none is set).
 */
export async function getStoredFeatureFlag(
	key: string,
	{ organizationId, userId }: { organizationId?: string; userId?: string },
): Promise<StoredFlag | null> {
	if (userId) {
		const userFlag = await getFlag(key, 'user', organizationId, userId)
		if (userFlag !== null) return { value: userFlag, level: 'user' }
	}

	if (organizationId) {
		const orgFlag = await getFlag(key, 'organization', organizationId)
		if (orgFlag !== null) return { value: orgFlag, level: 'organization' }
	}

	const systemFlag = await getFlag(key, 'system')
	return systemFlag === null ? null : { value: systemFlag, level: 'system' }
}

/** The flag's value as stored (`null` when none is set). */
export async function getRawFeatureFlag(
	key: string,
	scope: { organizationId?: string; userId?: string },
) {
	return (await getStoredFeatureFlag(key, scope))?.value ?? null
}

/**
 * Whether a stored flag is an Admin override of a module (#127): any user or
 * organization row (an explicit decision for that person or restaurant), and a
 * system row only when it is `true` (on for everyone). The migrations seed a
 * system `false` row for every module flag as its default, which is not an
 * override: it must not block a plan that includes the module.
 */
export function isModuleOverride(stored: StoredFlag | null): boolean {
	if (!stored) return false
	return stored.level !== 'system' || stored.value === true
}

/** The override value of a module flag, or `null` when there is none. */
export async function getModuleOverride(
	key: string,
	scope: { organizationId?: string; userId?: string },
): Promise<unknown> {
	const stored = await getStoredFeatureFlag(key, scope)
	return isModuleOverride(stored) ? stored!.value : null
}
