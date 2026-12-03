import { z } from 'zod'

/**
 * "Tell app users when an update is needed" (#299). The version policy of the
 * operator app and the customer app, as Admin sets it and as the apps read it.
 * Pure: no I/O, no framework, so the App route, Admin's form and both React
 * Native apps use the same comparison and the same words for the three states.
 *
 * A build reports its store version (`1`, `1.2` or `1.2.3`). Below the minimum
 * the app is blocked until it is updated; below the recommended version it
 * shows a dismissable banner. An unreadable version or policy never blocks:
 * the app carries on.
 */

export const APP_VERSION_APPS = ['operator', 'customer'] as const
export type AppVersionApp = (typeof APP_VERSION_APPS)[number]

export const APP_VERSION_PLATFORMS = ['ios', 'android'] as const
export type AppVersionPlatform = (typeof APP_VERSION_PLATFORMS)[number]

/** `1`, `1.2` or `1.2.3`: digits only, no pre-release tags, no `v`. */
const VERSION_PATTERN = /^\d{1,6}(?:\.\d{1,6}){0,2}$/

/** The three numbers of a version, or null when it is not one. */
export function parseVersion(
	version: string | null | undefined,
): [number, number, number] | null {
	if (typeof version !== 'string') return null
	const text = version.trim()
	if (!VERSION_PATTERN.test(text)) return null
	const [major = 0, minor = 0, patch = 0] = text.split('.').map(Number)
	return [major, minor, patch]
}

/** -1, 0 or 1; null when either side is not a version (so the caller can fail open). */
export function compareVersions(
	a: string | null | undefined,
	b: string | null | undefined,
): -1 | 0 | 1 | null {
	const left = parseVersion(a)
	const right = parseVersion(b)
	if (!left || !right) return null
	for (let index = 0; index < 3; index += 1) {
		if (left[index]! < right[index]!) return -1
		if (left[index]! > right[index]!) return 1
	}
	return 0
}

export const MAX_UPDATE_MESSAGE_LENGTH = 300

/** A store listing: https only, so the Update button never opens anything else. */
export function isStoreUrl(value: string | null | undefined): boolean {
	if (!value) return false
	try {
		const url = new URL(value)
		return url.protocol === 'https:' && url.hostname.length > 0
	} catch {
		return false
	}
}

/** A blank string means "no policy for this level", the same as null. */
const optionalVersion = z.preprocess(
	(value) => (typeof value === 'string' && value.trim() === '' ? null : value),
	z
		.string()
		.trim()
		.regex(VERSION_PATTERN, 'Use a version like 1.2.0')
		.nullable()
		.optional(),
)

/** What the public route (`GET /resources/app-version`) answers. No personal data. */
export const appVersionResponseSchema = z.object({
	app: z.enum(APP_VERSION_APPS),
	platform: z.enum(APP_VERSION_PLATFORMS),
	recommendedVersion: z.string().nullable(),
	minimumVersion: z.string().nullable(),
	message: z.string().nullable(),
	storeUrl: z.string().nullable(),
})
export type AppVersionResponse = z.infer<typeof appVersionResponseSchema>

/**
 * Admin's form for one app and platform. Blank versions mean "no policy" for
 * that level. The minimum may not be above the recommended version, which would
 * block people the banner says are fine.
 */
export const appVersionPolicyInputSchema = z
	.object({
		app: z.enum(APP_VERSION_APPS),
		platform: z.enum(APP_VERSION_PLATFORMS),
		recommendedVersion: optionalVersion,
		minimumVersion: optionalVersion,
		message: z
			.string()
			.trim()
			.max(MAX_UPDATE_MESSAGE_LENGTH)
			.nullable()
			.optional(),
		storeUrl: z
			.string()
			.trim()
			.max(500)
			.nullable()
			.optional()
			.refine((value) => !value || isStoreUrl(value), {
				message: 'Use a full https:// link to the store listing',
			}),
	})
	.superRefine((input, ctx) => {
		if (
			input.recommendedVersion &&
			input.minimumVersion &&
			compareVersions(input.minimumVersion, input.recommendedVersion) === 1
		) {
			ctx.addIssue({
				code: 'custom',
				path: ['minimumVersion'],
				message: 'The minimum cannot be above the recommended version',
			})
		}
	})
export type AppVersionPolicyInput = z.infer<typeof appVersionPolicyInputSchema>

export type UpdateState =
	| { kind: 'none' }
	| {
			kind: 'available' | 'required'
			message: string | null
			storeUrl: string | null
			recommendedVersion: string | null
			minimumVersion: string | null
	  }

/**
 * What the app shows for the build it is running. `required` below the
 * minimum, `available` below the recommended version (and not required),
 * otherwise nothing. A policy or a build version that cannot be read is
 * "nothing": an app never blocks on data it cannot trust.
 */
export function evaluateUpdate(input: {
	currentVersion: string | null | undefined
	policy: Pick<
		AppVersionResponse,
		'recommendedVersion' | 'minimumVersion' | 'message' | 'storeUrl'
	> | null
}): UpdateState {
	const { currentVersion, policy } = input
	if (!policy || !parseVersion(currentVersion)) return { kind: 'none' }
	const carried = {
		message: policy.message?.trim() || null,
		storeUrl: isStoreUrl(policy.storeUrl) ? policy.storeUrl : null,
		recommendedVersion: policy.recommendedVersion,
		minimumVersion: policy.minimumVersion,
	}
	if (compareVersions(currentVersion, policy.minimumVersion) === -1) {
		return { kind: 'required', ...carried }
	}
	if (compareVersions(currentVersion, policy.recommendedVersion) === -1) {
		return { kind: 'available', ...carried }
	}
	return { kind: 'none' }
}

/** The policy the public route answers for an app with no row yet: nothing asked. */
export function emptyAppVersionPolicy(
	app: AppVersionApp,
	platform: AppVersionPlatform,
): AppVersionResponse {
	return {
		app,
		platform,
		recommendedVersion: null,
		minimumVersion: null,
		message: null,
		storeUrl: null,
	}
}

/** The policy request an app sends: its kind, platform and (white-label) build slug. */
export const appVersionQuerySchema = z.object({
	app: z.enum(APP_VERSION_APPS),
	platform: z.enum(APP_VERSION_PLATFORMS),
	slug: z
		.string()
		.trim()
		.toLowerCase()
		.regex(/^[a-z0-9][a-z0-9-]{0,62}$/)
		.optional(),
})

/** How long an app trusts an answer before asking again on resume. */
export const APP_VERSION_RECHECK_MS = 10 * 60 * 1000

/** The public route's cache lifetime, in seconds (browser and edge). */
export const APP_VERSION_CACHE_SECONDS = 300

/** Resume checks are throttled; the first check (start) always runs. */
export function shouldRecheckVersion(
	lastCheckedAt: number | null,
	now: number,
): boolean {
	return lastCheckedAt === null || now - lastCheckedAt >= APP_VERSION_RECHECK_MS
}
