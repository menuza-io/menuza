import {
	APP_VERSION_CACHE_SECONDS,
	appVersionQuerySchema,
} from '@repo/common/app-version'
import { getClientIp } from '@repo/security'
import { type LoaderFunctionArgs } from 'react-router'
import { resolveAppVersionPolicy } from '#app/utils/app-version/policy.server.ts'
import {
	checkRateLimit,
	createRateLimitResponse,
	PUBLIC_SITE_RATE_LIMIT,
} from '#app/utils/rate-limit.server.ts'

/**
 * `GET /resources/app-version?app=operator|customer&platform=ios|android[&slug=]`:
 * the version policy the operator app and the customer app read at start and
 * on resume. Public and cached for five minutes: it holds the recommended and
 * minimum versions, an optional message and a store link, and nothing about
 * the caller (no cookie is read, no account, no address). `slug` is accepted
 * and ignored: a white-label build passes it, and every build shares one
 * policy here.
 */
export async function loader({ request }: LoaderFunctionArgs) {
	const rate = await checkRateLimit(
		{ type: 'ip', value: getClientIp(request) },
		PUBLIC_SITE_RATE_LIMIT,
	)
	if (!rate.allowed) return createRateLimitResponse(rate.resetAt)
	const url = new URL(request.url)
	const query = appVersionQuerySchema.safeParse(
		Object.fromEntries(url.searchParams),
	)
	if (!query.success) {
		return Response.json({ error: 'Invalid query' }, { status: 400 })
	}
	const policy = await resolveAppVersionPolicy(query.data)
	return Response.json(policy, {
		headers: {
			'Cache-Control': `public, max-age=${APP_VERSION_CACHE_SECONDS}, s-maxage=${APP_VERSION_CACHE_SECONDS}`,
		},
	})
}
