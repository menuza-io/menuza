import {
	type PublicJobPosting,
	type PublicJobPostingListItem,
} from '@repo/common/job-posting'
import { type SiteFontSelection } from '@repo/common/site-fonts'
import { edgeCache } from '~/lib/site-headers'
import { getAppServiceBinding, getPublicAppUrl } from '~/lib/worker-env'

export type PublicSiteCustomFont = {
	url: string
	format: 'woff2' | 'woff' | 'truetype' | 'opentype'
}

export type PublicSiteTheme = {
	baseColor: string
	theme: string
	radius: string
	mode: 'light' | 'dark' | 'system'
	headingFont?: SiteFontSelection
	bodyFont?: SiteFontSelection
	headingCustomFont?: PublicSiteCustomFont | null
	bodyCustomFont?: PublicSiteCustomFont | null
	css: string
}

export type PublicSiteAnnouncement = {
	id: string
	content: string
	type: 'info' | 'warning' | 'error' | 'success'
	linkUrl: string | null
	linkLabel: string | null
	linkNewTab: boolean
	startsAt?: string | null
	endsAt?: string | null
}

export type PublicSiteRedirect = {
	id: string
	fromPath: string
	toPath: string
	statusCode: number
}

export type PublicOrganization = {
	id: string
	name: string
	slug: string
	customDomain?: string | null
	/** The primary domain is live; a secondary host redirects to it only then (#139). */
	customDomainActive?: boolean
	dataRegion?: string | null
	theme?: PublicSiteTheme
	locales?: string[]
	defaultLocale?: string
	locale?: string
	siteIcon?: {
		original: string
		favicon32: string
		favicon16: string
		appleTouchIcon: string
	} | null
	announcements?: PublicSiteAnnouncement[]
	redirects?: PublicSiteRedirect[]
	facebookPixelId?: string | null
	googleTagManagerId?: string | null
	googleAnalyticsId?: string | null
	tiktokPixelId?: string | null
	/**
	 * Published legal pages by kind, as site paths. Absent on payloads cached
	 * before the field existed: no links are shown then.
	 */
	legalPages?: Partial<
		Record<'privacy' | 'terms' | 'cookies' | 'accessibility', string>
	>
	/** The cookie banner mode; absent means `off` (tags load as before). */
	consent?: { mode: 'required' | 'notice' | 'off' }
	/** Verification codes for the home page meta tags. */
	siteVerification?: { google: string[]; bing: string | null }
	/** IndexNow key served at `/<key>.txt`. */
	indexNowKey?: string | null
}

function getAppUrl(): string {
	return getPublicAppUrl()
}

/**
 * `missing` is the App's definite answer (404: no such published site or
 * page). `unavailable` is a timeout, a rate limit or a server error: the
 * caller knows nothing, and must not treat it as "does not exist".
 */
type AppJsonResult<T> =
	{ status: 'ok'; data: T } | { status: 'missing' } | { status: 'unavailable' }

async function fetchAppJsonResult<T>(
	url: string,
	useCache = true,
): Promise<AppJsonResult<T>> {
	const cache = useCache ? edgeCache() : null
	const cacheRequest = new Request(url, { method: 'GET' })
	if (cache) {
		const cached = await cache.match(cacheRequest)
		if (cached?.ok) {
			try {
				return { status: 'ok', data: (await cached.json()) as T }
			} catch {
				/* fall through to network */
			}
		}
	}

	try {
		const appFetcher = getAppServiceBinding()
		const fetchImpl = appFetcher ? appFetcher.fetch.bind(appFetcher) : fetch
		const response = await fetchImpl(url, {
			headers: { Accept: 'application/json' },
			signal: AbortSignal.timeout(6_000),
		})
		if (!response.ok) {
			return { status: response.status === 404 ? 'missing' : 'unavailable' }
		}
		const data = (await response.json()) as T
		if (cache) {
			void cache.put(
				cacheRequest,
				new Response(JSON.stringify(data), {
					headers: {
						'Content-Type': 'application/json',
						'Cache-Control': 'max-age=10',
					},
				}),
			)
		}
		return { status: 'ok', data }
	} catch {
		return { status: 'unavailable' }
	}
}

async function fetchAppJson<T>(
	url: string,
	useCache = true,
): Promise<T | null> {
	const result = await fetchAppJsonResult<T>(url, useCache)
	return result.status === 'ok' ? result.data : null
}

async function postAppJson(url: string, body: unknown): Promise<boolean> {
	try {
		const appFetcher = getAppServiceBinding()
		const fetchImpl = appFetcher ? appFetcher.fetch.bind(appFetcher) : fetch
		const response = await fetchImpl(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Accept: 'application/json',
			},
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(4_000),
		})
		return response.ok
	} catch {
		return false
	}
}

export async function recordSiteRedirectHit(
	redirectId: string,
): Promise<boolean> {
	return postAppJson(`${getAppUrl()}/resources/sites/redirect-hit`, {
		id: redirectId,
	})
}

export async function recordSiteNotFound(options: {
	slug?: string | null
	host?: string | null
	path: string
	referrer?: string | null
	userAgent?: string | null
}): Promise<boolean> {
	return postAppJson(`${getAppUrl()}/resources/sites/not-found`, options)
}

export type PublishedOrganizationResult = {
	organization: PublicOrganization | null
	/** The App could not answer: not the same as "no published site". */
	unavailable: boolean
}

async function fetchPublicOrganizationResult(
	params: URLSearchParams,
): Promise<PublishedOrganizationResult> {
	const result = await fetchAppJsonResult<PublicOrganization>(
		`${getAppUrl()}/resources/sites?${params.toString()}`,
	)
	if (result.status !== 'ok') {
		return { organization: null, unavailable: result.status === 'unavailable' }
	}
	const data = result.data
	if (!data?.name || !data?.slug) {
		return { organization: null, unavailable: false }
	}
	return { organization: data, unavailable: false }
}

async function fetchPublicOrganization(
	params: URLSearchParams,
): Promise<PublicOrganization | null> {
	return (await fetchPublicOrganizationResult(params)).organization
}

/**
 * Like `fetchPublishedOrganizationForHost`, and also says whether the App
 * failed to answer, so a caller can answer 503 instead of "no site here".
 */
export async function fetchPublishedOrganizationResultForHost(
	orgSlug: string | null,
	customHost: string | null,
	locale?: string | null,
): Promise<PublishedOrganizationResult> {
	const params = orgSlug
		? new URLSearchParams({ slug: orgSlug })
		: customHost
			? new URLSearchParams({ host: customHost })
			: null
	if (!params) return { organization: null, unavailable: false }
	if (locale) params.set('lng', locale)
	return fetchPublicOrganizationResult(params)
}

export async function fetchPublishedOrganizationForHost(
	orgSlug: string | null,
	customHost: string | null,
	locale?: string | null,
): Promise<PublicOrganization | null> {
	if (orgSlug) return fetchPublishedOrganization(orgSlug, locale)
	if (customHost) return fetchPublishedOrganizationByHost(customHost, locale)
	return null
}

/**
 * Fetch a published organization by slug from the main app public API.
 */
export async function fetchPublishedOrganization(
	slug: string,
	locale?: string | null,
): Promise<PublicOrganization | null> {
	const params = new URLSearchParams({ slug })
	if (locale) params.set('lng', locale)
	return fetchPublicOrganization(params)
}

/**
 * Fetch a published organization by custom domain host.
 */
export async function fetchPublishedOrganizationByHost(
	host: string,
	locale?: string | null,
): Promise<PublicOrganization | null> {
	const params = new URLSearchParams({ host })
	if (locale) params.set('lng', locale)
	return fetchPublicOrganization(params)
}

export type PublicWebsitePageSection = {
	id: string
	type: string
	position: number
	config: any
}

export type PublicWebsitePage = {
	id: string
	title: string
	slug: string
	isHomePage: boolean
	seo?: {
		title: string
		description: string
		imageUrl: string | null
		noIndex: boolean
	}
	sections: PublicWebsitePageSection[]
	/** A running A/B test of one section (#338): variant B, localized like the section. */
	experiment?: { id: string; sectionId: string; variantConfig: unknown } | null
	/** Set by the App only after it verified the signed preview token. */
	previewVerified?: boolean
}

export async function fetchPublishedSitePage(options: {
	slug?: string | null
	host?: string | null
	pageSlug?: string
	home?: boolean
	preview?: boolean
	previewToken?: string | null
	lng?: string | null
}): Promise<PublicWebsitePage | null> {
	const params = new URLSearchParams()
	if (options.slug) params.set('slug', options.slug)
	if (options.host) params.set('host', options.host)
	if (options.home) params.set('home', 'true')
	if (options.pageSlug) params.set('page', options.pageSlug)
	if (options.preview) {
		params.set('preview', 'true')
		if (options.previewToken) params.set('pt', options.previewToken)
	}
	if (options.lng) params.set('lng', options.lng)

	return fetchAppJson<PublicWebsitePage>(
		`${getAppUrl()}/resources/sites/page?${params.toString()}`,
		!options.preview,
	)
}

export type PublicSitePageListing = {
	slug: string
	isHomePage: boolean
	/** In the site's default language. */
	title: string
	description: string | null
	updatedAt: string
}

export type PublicSitePages = {
	pages: PublicSitePageListing[]
	homePage: 'none' | 'indexable' | 'noindex'
}

/**
 * Published pages that may appear in search results (no drafts, no pages
 * marked "hide from search engines"), for `sitemap.xml` and `llms.txt`.
 * `null` means the call failed (App down, rate limited), which is different
 * from a site that really has no pages.
 */
export async function fetchPublishedSitePages(options: {
	slug?: string | null
	host?: string | null
}): Promise<PublicSitePages | null> {
	const params = new URLSearchParams()
	if (options.slug) params.set('slug', options.slug)
	if (options.host) params.set('host', options.host)
	if (!params.size) return null
	const data = await fetchAppJson<Partial<PublicSitePages>>(
		`${getAppUrl()}/resources/sites/pages?${params.toString()}`,
	)
	if (!data || !Array.isArray(data.pages)) return null
	return { pages: data.pages, homePage: data.homePage ?? 'none' }
}

export type PublicShopProduct = {
	name: string
	description: string | null
	priceCents: number
	currency: string
	processor?: 'connect' | 'mor' | 'checkout'
	platformFeePercent: number
	platformFeeCents: number
	orgPayoutCents: number
}

export type PublicShopPayload = {
	available: true
	processor?: 'connect' | 'mor' | 'checkout'
	organization: { name: string; slug: string }
	product: PublicShopProduct
}

export type PublicShopOrderStatus = {
	status: string
	productName: string
	amountCents: number | null
	currency: string
}

export async function fetchPublishedShopProduct(options: {
	slug?: string | null
	host?: string | null
}): Promise<PublicShopPayload | null> {
	const params = new URLSearchParams()
	if (options.slug) params.set('slug', options.slug)
	if (options.host) params.set('host', options.host)
	if (!params.size) return null

	return fetchAppJson<PublicShopPayload>(
		`${getAppUrl()}/resources/sites/shop?${params.toString()}`,
	)
}

export async function fetchShopOrderStatus(options: {
	slug?: string | null
	host?: string | null
	sessionId?: string | null
	paymentIntentId?: string | null
	checkoutId?: string | null
	checkoutPaymentId?: string | null
}): Promise<PublicShopOrderStatus | null> {
	const params = new URLSearchParams()
	if (options.sessionId) params.set('session_id', options.sessionId)
	if (options.paymentIntentId) {
		params.set('payment_intent', options.paymentIntentId)
	}
	if (options.checkoutId) params.set('checkout_id', options.checkoutId)
	if (options.checkoutPaymentId) {
		params.set('cko_payment_id', options.checkoutPaymentId)
	}
	if (options.slug) params.set('slug', options.slug)
	if (options.host) params.set('host', options.host)
	if (
		!params.has('session_id') &&
		!params.has('payment_intent') &&
		!params.has('checkout_id') &&
		!params.has('cko_payment_id')
	) {
		return null
	}

	return fetchAppJson<PublicShopOrderStatus>(
		`${getAppUrl()}/resources/sites/shop/order?${params.toString()}`,
		false,
	)
}

/**
 * Creates a Stripe Checkout session via the App. Pass the browser's
 * `Authorization: Bearer <tenant access token>` when the customer is signed in;
 * omit it for guest checkout (customer identity is never taken from the body).
 */
export async function createShopCheckoutSession(
	body: { slug?: string; host?: string; embed?: boolean },
	authorization?: string | null,
) {
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Accept: 'application/json',
	}
	if (authorization) headers.Authorization = authorization

	const response = await fetch(`${getAppUrl()}/resources/sites/shop/checkout`, {
		method: 'POST',
		headers,
		body: JSON.stringify(body),
		signal: AbortSignal.timeout(10_000),
	})

	if (!response.ok) {
		return null
	}

	return response.json() as Promise<{
		checkoutUrl?: string
		sessionId?: string
		processor?: 'connect' | 'mor' | 'checkout'
		error?: string
	}>
}

/**
 * Creates an inline card payment via the App. Same auth model as checkout —
 * signed-in customers forward `Authorization`; guests omit it.
 */
export async function createShopPaymentIntent(
	body: { slug?: string; host?: string },
	authorization?: string | null,
) {
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		Accept: 'application/json',
	}
	if (authorization) headers.Authorization = authorization

	const response = await fetch(
		`${getAppUrl()}/resources/sites/shop/payment-intent`,
		{
			method: 'POST',
			headers,
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(10_000),
		},
	)

	if (!response.ok) {
		try {
			const data = (await response.json()) as { error?: string }
			return { error: data.error || 'Payment setup failed' }
		} catch {
			return { error: 'Payment setup failed' }
		}
	}

	return response.json() as Promise<{
		clientSecret?: string
		paymentIntentId?: string
		publishableKey?: string
		error?: string
	}>
}

export type PublicCareersListing = {
	organization: { name: string }
	postings: PublicJobPostingListItem[]
}

export type PublicCareersPosting = {
	organization: { name: string }
	posting: PublicJobPosting
}

function careersParams(options: {
	slug?: string | null
	host?: string | null
	/** The language the visitor reads; untranslated copy falls back to the default. */
	locale?: string | null
}): URLSearchParams | null {
	const params = new URLSearchParams()
	if (options.slug) params.set('slug', options.slug)
	if (options.host) params.set('host', options.host)
	if (params.size && options.locale) params.set('locale', options.locale)
	return params.size ? params : null
}

/**
 * Live job postings for the careers page, or `null` when the organization has
 * no careers pages (site unpublished or `staffing.hiring` off). Public content
 * only: no person data crosses this call.
 */
export async function fetchPublishedCareers(options: {
	slug?: string | null
	host?: string | null
	locale?: string | null
}): Promise<PublicCareersListing | null> {
	const params = careersParams(options)
	if (!params) return null
	return fetchAppJson<PublicCareersListing>(
		`${getAppUrl()}/resources/sites/careers?${params.toString()}`,
		false,
	)
}

/** One live posting with its description and questions, or `null`. */
export async function fetchPublishedJobPosting(options: {
	slug?: string | null
	host?: string | null
	locale?: string | null
	posting: string
}): Promise<PublicCareersPosting | null> {
	const params = careersParams(options)
	if (!params) return null
	params.set('posting', options.posting)
	return fetchAppJson<PublicCareersPosting>(
		`${getAppUrl()}/resources/sites/careers?${params.toString()}`,
		false,
	)
}
