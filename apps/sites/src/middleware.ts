import { embedFrameOrigins } from '@repo/common/site-embeds'
import { resolveSiteLocaleRequest } from '@repo/common/site-locales'
import {
	cacheControlBeforeBoundary,
	nextAnnouncementBoundary,
} from '@repo/common/announcement-window'
import { defineMiddleware } from 'astro:middleware'
import { createSiteI18n } from '~/lib/i18n'
import {
	fetchPublishedOrganizationForHost,
	fetchPublishedOrganizationResultForHost,
	fetchPublishedSitePage,
	recordSiteRedirectHit,
} from '~/lib/org'
import {
	type SiteHostEnv,
	getSiteHostSuffixes,
	resolveHost,
} from '~/lib/resolve-host'
import { secondaryHostRedirect } from '~/lib/secondary-host'
import { isInlineShopCheckoutEnabled } from '~/lib/shop'
import {
	asAstroResponse,
	edgeCache,
	isCareersPage,
	isShopOrderStatusPage,
	isSitesAppRoute,
	isSitesProduction,
	publishedHtmlCacheUrl,
	shouldCachePublishedHtml,
	sitesConnectSrc,
	sitesFrameSrc,
	sitesScriptSrc,
	sitesScriptSrcAttr,
	sitesShopCheckoutConnectSrc,
	sitesShopCheckoutScriptSrc,
} from '~/lib/site-headers'
import {
	getPublicAppUrl,
	getSiteHostEnv,
	getTenantApiUrl,
	getTenantApiUrlKsa,
} from '~/lib/worker-env'

export {
	resolveHost,
	resolveOrgSlugFromHost,
	type HostResolution,
} from '~/lib/resolve-host'

function siteHostEnv() {
	return getSiteHostEnv()
}

function runtimeUrls() {
	const appUrl = getPublicAppUrl()
	const tenantApiUrl = getTenantApiUrl()
	const tenantApiUrlKsa = getTenantApiUrlKsa()
	return { appUrl, tenantApiUrl, tenantApiUrlKsa }
}

const inlineShopCheckoutEnabled = isInlineShopCheckoutEnabled()
const shopCheckoutCsp = {
	inlineCard: inlineShopCheckoutEnabled,
	hostedEmbed: true,
}

const isProduction = isSitesProduction()

function securityHeadersFor(
	env: SiteHostEnv,
	embedOrigins: readonly string[] = [],
) {
	const { appUrl, tenantApiUrl, tenantApiUrlKsa } = runtimeUrls()
	const connectSrc = [
		sitesConnectSrc([appUrl, tenantApiUrl, tenantApiUrlKsa]),
		sitesShopCheckoutConnectSrc(shopCheckoutCsp),
	]
		.filter(Boolean)
		.join(' ')
	const imgSrc = `img-src 'self' data: ${appUrl} https://www.facebook.com https://analytics.tiktok.com`
	const fontSrc = `font-src 'self' data: ${appUrl}`
	const frameAncestors = getSiteHostSuffixes(env)
		.flatMap((domain) => [`*.${domain}:*`, `*.${domain}`])
		.join(' ')

	return {
		'X-Content-Type-Options': 'nosniff',
		'Referrer-Policy': 'strict-origin-when-cross-origin',
		'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), usb=()',
		'Content-Security-Policy': [
			"default-src 'self'",
			connectSrc,
			`${sitesScriptSrc(!isProduction)}${sitesShopCheckoutScriptSrc(shopCheckoutCsp)}`,
			sitesScriptSrcAttr(!isProduction),
			"style-src 'self' 'unsafe-inline'",
			fontSrc,
			imgSrc,
			"object-src 'none'",
			"base-uri 'self'",
			"form-action 'self'",
			sitesFrameSrc(shopCheckoutCsp, embedOrigins),
			`frame-ancestors 'self' ${frameAncestors}${isProduction ? '' : ' localhost:*'}`,
		]
			.filter(Boolean)
			.join('; '),
		...(isProduction
			? {
					'Strict-Transport-Security':
						'max-age=63072000; includeSubDomains; preload',
				}
			: {}),
	}
}

/** The embed providers' origins for a page's `frame-src`; none on any failure. */
async function pageEmbedFrameOrigins(
	promise:
		| Promise<{
				sections: ReadonlyArray<{ id?: string; type: string; config: unknown }>
		  } | null>
		| undefined,
) {
	if (!promise) return []
	try {
		const page = await promise
		return page ? embedFrameOrigins(page.sections) : []
	} catch {
		return []
	}
}

function isStaticPath(pathname: string) {
	return (
		pathname.startsWith('/_astro') ||
		pathname.startsWith('/fonts') ||
		pathname.startsWith('/api/') ||
		/\.(?:css|js|mjs|map|png|jpe?g|gif|svg|ico|webp|woff2?|ttf)$/i.test(
			pathname,
		)
	)
}

function withSecurityHeaders(
	response: Response,
	pathname: string,
	env: SiteHostEnv,
	cacheControl?: string,
	embedOrigins: readonly string[] = [],
) {
	for (const [key, value] of Object.entries(
		securityHeadersFor(env, embedOrigins),
	)) {
		response.headers.set(key, value)
	}

	const existingVary = response.headers.get('Vary')
	const varyValues = new Set(
		existingVary ? existingVary.split(',').map((v) => v.trim()) : [],
	)
	varyValues.add('Host')
	varyValues.add('Accept-Encoding')
	response.headers.set('Vary', Array.from(varyValues).join(', '))

	if (pathname.startsWith('/api/')) {
		response.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate')
	} else if (cacheControl) {
		response.headers.set('Cache-Control', cacheControl)
	}

	return response
}

function waitUntil(context: { locals: App.Locals }, task: Promise<unknown>) {
	const locals = context.locals as App.Locals & {
		cfContext?: { waitUntil?: (promise: Promise<unknown>) => void }
		runtime?: { ctx?: { waitUntil?: (promise: Promise<unknown>) => void } }
	}
	if (typeof locals.cfContext?.waitUntil === 'function') {
		locals.cfContext.waitUntil(task)
		return
	}
	try {
		if (typeof locals.runtime?.ctx?.waitUntil === 'function') {
			locals.runtime.ctx.waitUntil(task)
			return
		}
	} catch {
		// Ignore if runtime.ctx getter throws in newer Astro versions
	}
	void task
}

export const onRequest = defineMiddleware(async (context, next) => {
	const hostEnv = siteHostEnv()
	const url = new URL(context.request.url)
	const host = context.request.headers.get('host') || url.host
	const resolved = resolveHost(host, hostEnv)

	context.locals.orgSlug = resolved.kind === 'slug' ? resolved.orgSlug : null
	context.locals.customHost = resolved.kind === 'custom' ? resolved.host : null
	context.locals.requestedLocale ??= 'en'
	context.locals.defaultLocale ??= 'en'
	context.locals.i18n ??= createSiteI18n(context.locals.requestedLocale)
	context.locals.organization = null
	context.locals.organizationUnavailable = false

	if (isStaticPath(url.pathname)) {
		return withSecurityHeaders(await next(), url.pathname, hostEnv)
	}

	const cache = edgeCache()
	const cacheHtml = shouldCachePublishedHtml(context.request, url, isProduction)
	const cacheKey = new Request(publishedHtmlCacheUrl(url, host).toString(), {
		method: 'GET',
	})
	if (cache && cacheHtml) {
		const cached = await cache.match(cacheKey)
		if (cached?.status === 200) {
			return asAstroResponse(cached)
		}
	}

	const lookup = await fetchPublishedOrganizationResultForHost(
		context.locals.orgSlug,
		context.locals.customHost,
	)
	let organization = lookup.organization
	context.locals.organizationUnavailable = lookup.unavailable

	// A host that only redirects (the other form of the primary, an old domain)
	// sends visitors to the primary, keeping the path and the query (#139).
	const secondaryTarget = organization
		? secondaryHostRedirect({
				customHost: context.locals.customHost,
				primaryHost: organization.customDomain,
				primaryActive: organization.customDomainActive,
				url,
			})
		: null
	if (secondaryTarget) {
		return withSecurityHeaders(
			new Response(null, {
				status: 301,
				headers: { Location: secondaryTarget },
			}),
			url.pathname,
			hostEnv,
		)
	}

	const enabledLocales = organization?.locales ?? ['en']
	const defaultLocale = organization?.defaultLocale ?? 'en'
	context.locals.defaultLocale = defaultLocale

	const localeResult = resolveSiteLocaleRequest({
		pathname: url.pathname,
		search: url.search,
		enabledLocales,
		defaultLocale,
	})

	if (localeResult.kind === 'not_found') {
		return withSecurityHeaders(
			new Response('Not Found', { status: 404, statusText: 'Not Found' }),
			url.pathname,
			hostEnv,
		)
	}

	if (localeResult.kind === 'redirect') {
		return withSecurityHeaders(
			new Response(null, {
				status: 301,
				headers: { Location: localeResult.location },
			}),
			url.pathname,
			hostEnv,
		)
	}

	context.locals.requestedLocale = localeResult.locale
	context.locals.i18n = createSiteI18n(localeResult.locale)

	if (organization && localeResult.locale !== defaultLocale) {
		organization = await fetchPublishedOrganizationForHost(
			context.locals.orgSlug,
			context.locals.customHost,
			localeResult.locale,
		)
	}
	context.locals.organization = organization

	const routedPathname =
		localeResult.kind === 'rewrite' ? localeResult.pathname : url.pathname

	// Check for tenant-configured redirects
	if (organization?.redirects && organization.redirects.length > 0) {
		const normalize = (p: string) => {
			const clean = p.trim().toLowerCase()
			return clean.length > 1 && clean.endsWith('/')
				? clean.slice(0, -1)
				: clean
		}

		const candidatePaths = new Set([
			normalize(url.pathname),
			normalize(routedPathname),
		])

		const matchedRedirect = organization.redirects.find((r) =>
			candidatePaths.has(normalize(r.fromPath)),
		)

		if (matchedRedirect) {
			let destination = matchedRedirect.toPath.trim()

			// Reject scheme-relative or invalid destinations
			// External targets must be https: an http:// redirect would downgrade
			// visitors of an HTTPS-only site onto cleartext.
			const isExternal = destination.startsWith('https://')
			const isInternal =
				destination.startsWith('/') &&
				!destination.startsWith('//') &&
				!destination.startsWith('/\\')

			if (!isExternal && !isInternal) {
				// Invalid/unsafe destination, ignore redirect
			} else {
				waitUntil(context, recordSiteRedirectHit(matchedRedirect.id))

				if (!isExternal) {
					// Preserve locale prefix if non-default locale was used and destination is relative
					if (
						localeResult.kind === 'rewrite' &&
						localeResult.locale !== defaultLocale &&
						!destination.startsWith(`/${localeResult.locale}/`) &&
						destination !== `/${localeResult.locale}`
					) {
						const cleanDest = destination.startsWith('/')
							? destination
							: `/${destination}`
						destination = `/${localeResult.locale}${cleanDest === '/' ? '' : cleanDest}`
					}

					// Forward query search params if not already present in destination
					if (url.search && !destination.includes('?')) {
						destination = `${destination}${url.search}`
					}
				}

				return withSecurityHeaders(
					new Response(null, {
						status: matchedRedirect.statusCode,
						headers: { Location: destination },
					}),
					url.pathname,
					hostEnv,
				)
			}
		}
	}
	if (organization && !isSitesAppRoute(routedPathname)) {
		const pageSlug = routedPathname.replace(/^\/+|\/+$/g, '')
		context.locals.publishedPagePromise = fetchPublishedSitePage({
			slug: context.locals.orgSlug,
			host: context.locals.customHost,
			home: pageSlug === '',
			pageSlug: pageSlug || undefined,
			preview: url.searchParams.get('preview') === 'true',
			previewToken: url.searchParams.get('pt'),
			lng: localeResult.locale,
		})
	}

	// Sample before `next()` so a boundary that falls during render is not
	// skipped when clamping Cache-Control afterwards.
	const renderStartedAt = Date.now()
	// `next(path)` rewrites without re-running this middleware. `context.rewrite()`
	// would start a new render, reset locals, and serve the default locale.
	const response =
		localeResult.kind === 'rewrite'
			? await next(`${localeResult.pathname}${localeResult.search}`)
			: await next()

	const now = Date.now()
	const htmlCacheControl = cacheHtml
		? cacheControlBeforeBoundary(
				nextAnnouncementBoundary(
					organization?.announcements ?? [],
					renderStartedAt,
				),
				now,
				{ maxAge: 60, staleWhileRevalidate: 300 },
			)
		: isCareersPage(url.pathname) || isShopOrderStatusPage(url.pathname)
			? 'no-store'
			: undefined
	// Embed sections: this page's frame-src names only the providers its
	// own sections use. The page has already rendered, so its promise is settled.
	const embedOrigins = await pageEmbedFrameOrigins(
		context.locals.publishedPagePromise,
	)
	const secured = withSecurityHeaders(
		response,
		url.pathname,
		hostEnv,
		response.status === 200 ? htmlCacheControl : undefined,
		embedOrigins,
	)

	if (
		cache &&
		cacheHtml &&
		secured.status === 200 &&
		htmlCacheControl !== 'no-store'
	) {
		waitUntil(context, cache.put(cacheKey, secured.clone()))
	}

	return secured
})
