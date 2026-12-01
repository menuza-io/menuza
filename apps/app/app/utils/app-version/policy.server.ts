import {
	type AppVersionApp,
	type AppVersionPlatform,
	type AppVersionResponse,
	emptyAppVersionPolicy,
} from '@repo/common/app-version'
import { readStoreUrls } from '@repo/common/customer-app'
import { and, AppVersionPolicy, CustomerApp, db, eq } from '@repo/database'

/**
 * The version policy an app asks for at start and on resume (#299): what
 * Admin set for its kind and platform, and the store listing its Update button
 * opens. The answer holds the policy and a store link and nothing about the
 * caller, so it is safe to cache publicly.
 *
 * A white-label customer app (its build `slug` names a `CustomerApp`) follows
 * its own store listing: the link comes from that app's validated store URLs
 * and never falls back to Menuza's default listing, which would send its
 * customers to the wrong app. The recommended and minimum versions are the
 * customer app's shared policy (every build comes from one codebase). A slug
 * that names no app, or an archived one, is the un-branded app.
 */
export async function resolveAppVersionPolicy(input: {
	app: AppVersionApp
	platform: AppVersionPlatform
	slug?: string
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
	const policy = { ...emptyAppVersionPolicy(input.app, input.platform), ...row }

	if (input.app === 'customer' && input.slug) {
		const [branded] = await db
			.select({ status: CustomerApp.status, storeUrls: CustomerApp.storeUrls })
			.from(CustomerApp)
			.where(eq(CustomerApp.slug, input.slug))
			.limit(1)
		if (branded && branded.status !== 'archived') {
			const urls = readStoreUrls(branded.storeUrls)
			policy.storeUrl =
				(input.platform === 'ios' ? urls.app_store : urls.play_store) ?? null
		}
	}
	return policy
}
