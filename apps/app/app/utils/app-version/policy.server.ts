import {
	type AppVersionApp,
	type AppVersionPlatform,
	type AppVersionResponse,
	emptyAppVersionPolicy,
} from '@repo/common/app-version'
import { and, AppVersionPolicy, db, eq } from '@repo/database'

/**
 * The version policy an app asks for at start and on resume: what Admin set
 * for its kind and platform, and the store listing its Update button opens.
 * The answer holds the policy and a store link and nothing about the caller,
 * so it is safe to cache publicly.
 */
export async function resolveAppVersionPolicy(input: {
	app: AppVersionApp
	platform: AppVersionPlatform
}): Promise<AppVersionResponse> {
	const [row] = await db
		.select({
			recommendedVersion: AppVersionPolicy.recommendedVersion,
			minimumVersion: AppVersionPolicy.minimumVersion,
			message: AppVersionPolicy.message,
			storeUrl: AppVersionPolicy.storeUrl,
		})
		.from(AppVersionPolicy)
		.where(
			and(
				eq(AppVersionPolicy.app, input.app),
				eq(AppVersionPolicy.platform, input.platform),
			),
		)
		.limit(1)
	return { ...emptyAppVersionPolicy(input.app, input.platform), ...row }
}
