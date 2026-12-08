import { type APIRoute } from 'astro'
import { buildRobotsTxt } from '~/lib/seo-files'
import {
	isRootSeoRequest,
	notFound,
	seoOrigin,
	serviceUnavailable,
	textResponse,
} from '~/lib/seo-response'

export const prerender = false

/**
 * Per-site `robots.txt`: points crawlers at this site's sitemap, keeps account
 * and checkout pages out of search, and closes hosts with no published site.
 */
export const GET: APIRoute = (context) => {
	if (!isRootSeoRequest(context)) return notFound()
	// The lookup failed: say so. `Disallow: /` here would be cached by crawlers
	// for up to a day and close every site over one short App outage.
	if (context.locals.organizationUnavailable) return serviceUnavailable()
	const organization = context.locals.organization
	return textResponse(
		buildRobotsTxt({
			origin: seoOrigin(context),
			indexable: organization !== null,
		}),
		'text/plain; charset=utf-8',
	)
}
