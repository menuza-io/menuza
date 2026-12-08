import { type ModuleKey } from '@repo/common/modules'
import { getModuleResolution } from '@repo/common/modules-server'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The 403 body every refused action in a read-only module carries (#127). */
export const MODULE_READ_ONLY_ERROR = 'module_read_only'

function readOnlyResponse(moduleKey: ModuleKey, readOnlyUntil: Date | null) {
	return Response.json(
		{
			error: MODULE_READ_ONLY_ERROR,
			module: moduleKey,
			readOnlyUntil: readOnlyUntil?.toISOString() ?? null,
		},
		{ status: 403 },
	)
}

/**
 * A module the plan no longer includes stays readable for 30 days: loaders
 * work, every action answers 403 `module_read_only`. Called by each module's
 * access guard after its feature check, so a new action in the module cannot
 * forget it. A module that is on (or off, which the feature check already
 * refused) passes.
 */
export async function requireModuleWritable(
	request: Request,
	organizationId: string,
	moduleKey: ModuleKey,
	now: Date = new Date(),
): Promise<void> {
	if (SAFE_METHODS.has(request.method.toUpperCase())) return
	await requireModuleWritableNow(organizationId, moduleKey, now)
}

/** The same check without a request, for token mints that grant writes. */
export async function requireModuleWritableNow(
	organizationId: string,
	moduleKey: ModuleKey,
	now: Date = new Date(),
): Promise<void> {
	const resolution = await getModuleResolution(organizationId, moduleKey, now)
	if (resolution.state === 'read_only') {
		throw readOnlyResponse(moduleKey, resolution.readOnlyUntil)
	}
}

/**
 * Credentials minted for a read-only module carry read grants only, so the
 * browser-direct calls to the region cannot write either (the region trusts
 * the grants in the token). Any other state returns the grants unchanged.
 */
export async function grantsForModuleState<T extends string>(
	organizationId: string,
	moduleKey: ModuleKey,
	grants: readonly T[],
	now: Date = new Date(),
): Promise<T[]> {
	const resolution = await getModuleResolution(organizationId, moduleKey, now)
	if (resolution.state !== 'read_only') return [...grants]
	return grants.filter((grant) => grant.startsWith('read:'))
}

/**
 * Whether the module is in its read-only window (#127). For pages that talk to
 * the region with a browser token and have no action of their own to guard:
 * they ask for a token without write rights when this is true.
 */
export async function isModuleReadOnly(
	organizationId: string,
	moduleKey: ModuleKey,
	now: Date = new Date(),
): Promise<boolean> {
	const resolution = await getModuleResolution(organizationId, moduleKey, now)
	return resolution.state === 'read_only'
}
