import { LRUCache } from 'lru-cache'
import { ENV } from 'varlock/env'
import { z } from 'zod'

import { getBrandDomain, getLocalDomain } from '@repo/config/brand'
import { and, db, eq, or, Organization } from '@repo/database'
import { TENANT_ORG_ID_PATTERN } from '@repo/tenant-db'

import { appFetchImpl, fetchApp } from './app-service.ts'
import { orgMatchesNodeRegion } from './region.ts'
import { getInternalCommandToken } from './secrets.ts'

const RESERVED_SUBDOMAINS = new Set([
	'app',
	'admin',
	'cms',
	'docs',
	'studio',
	'api',
	'api-ksa',
	'www',
	'mail',
	'ftp',
	'sites',
	'status',
	'cdn',
	'static',
	'assets',
])

export const publishedOrgSelect = {
	id: true,
	slug: true,
	customDomain: true,
	hasProvisionedDb: true,
	dataRegion: true,
} as const

export type PublishedOrganization = {
	id: string
	slug: string
	customDomain: string | null
	hasProvisionedDb: boolean
	dataRegion: string
	/** Display name; older App versions do not send it. */
	name?: string | null
}

const corsCache = new LRUCache<string, boolean>({
	max: 500,
	ttl: 30_000,
})

const LOOKUP_LOG_INTERVAL_MS = 60_000
const lookupLastLoggedAt = new Map<string, number>()

/**
 * Why an organization lookup against the App failed. The lookup runs on every
 * request, so an outage or a bad token would log once per request: each reason
 * and App host logs at most once a minute. Fields are limited to the host, a
 * status or an error name and code. Never the token, its length, the URL or an
 * error message (fetch errors can embed the request URL).
 */
function logLookupFailure(
	level: 'warn' | 'error',
	reason: string,
	detail: Record<string, string | number | undefined>,
) {
	const key = `${reason}:${String(detail.appHost)}`
	const now = Date.now()
	const last = lookupLastLoggedAt.get(key)
	if (last !== undefined && now - last < LOOKUP_LOG_INTERVAL_MS) return
	if (lookupLastLoggedAt.size >= 50) lookupLastLoggedAt.clear()
	lookupLastLoggedAt.set(key, now)
	console[level]('tenant org lookup failed', { reason, ...detail })
}

function safeHost(url: string) {
	try {
		return new URL(url).host
	} catch {
		return 'invalid-url'
	}
}

function appBaseUrl() {
	return (ENV.APP_URL || (ENV as { BASE_URL?: string }).BASE_URL || '').replace(
		/\/$/,
		'',
	)
}

async function lookupOrganizationFromDatabase(where: {
	id?: string
	slug?: string
	host?: string
}): Promise<PublishedOrganization | null> {
	const result = await queryOrganizationFromDatabase(where)
	return result.status === 'found' ? result.organization : null
}

type DatabaseOrganizationQuery =
	| { status: 'found'; organization: PublishedOrganization }
	| { status: 'not_found' }
	// The query threw, or this runtime has no control-plane database at all.
	| { status: 'error' }

/** Typed variant: a missing row is `not_found`, a failed or impossible query is `error`. */
async function queryOrganizationFromDatabase(where: {
	id?: string
	slug?: string
	host?: string
}): Promise<DatabaseOrganizationQuery> {
	if (ENV.TENANT_API_RUNTIME === 'workers') {
		return { status: 'error' }
	}

	try {
		const identity = where.id
			? eq(Organization.id, where.id)
			: or(
					where.slug
						? eq(Organization.slug, where.slug.toLowerCase())
						: undefined,
					where.host
						? eq(Organization.customDomain, where.host.toLowerCase())
						: undefined,
				)
		if (!identity) return { status: 'not_found' }

		const [organization] = await db
			.select({
				id: Organization.id,
				slug: Organization.slug,
				customDomain: Organization.customDomain,
				hasProvisionedDb: Organization.hasProvisionedDb,
				dataRegion: Organization.dataRegion,
				name: Organization.name,
			})
			.from(Organization)
			.where(
				and(
					eq(Organization.active, true),
					identity,
					where.id ? undefined : eq(Organization.sitePublished, true),
				),
			)
			.limit(1)
		return organization
			? { status: 'found', organization }
			: { status: 'not_found' }
	} catch (error) {
		console.warn('Database org lookup failed; trying APP_URL', error)
	}
	return { status: 'error' }
}

async function lookupOrganizationFromApp(query: {
	slug?: string
	host?: string
}): Promise<PublishedOrganization | null> {
	const appUrl = appBaseUrl()
	if (!appUrl || (!query.slug && !query.host)) return null

	const params = new URLSearchParams()
	if (query.slug) params.set('slug', query.slug)
	if (query.host) params.set('host', query.host)

	try {
		const response = await appFetchImpl()(
			`${appUrl}/resources/sites?${params}`,
			{
				headers: { Accept: 'application/json' },
			},
		)
		if (!response.ok) return null
		const data = (await response.json()) as {
			id?: string
			slug?: string
			customDomain?: string | null
			dataRegion?: string | null
		}
		if (!data.id || !data.slug) return null
		return {
			id: data.id,
			slug: data.slug,
			customDomain: data.customDomain ?? null,
			hasProvisionedDb: true,
			dataRegion: data.dataRegion || 'us',
		}
	} catch (error) {
		console.warn('APP_URL org lookup failed', error)
		return null
	}
}

function brandDomain() {
	return (ENV.ROOT_APP || getBrandDomain()).toLowerCase()
}

function parseOrigin(origin: string): URL | null {
	try {
		return new URL(origin)
	} catch {
		return null
	}
}

function isLocalDevHost(hostname: string) {
	return (
		hostname === 'localhost' ||
		hostname === '127.0.0.1' ||
		hostname.endsWith('.localhost')
	)
}

export type OriginBinding =
	| { kind: 'slug'; slug: string }
	| { kind: 'custom'; host: string }
	| { kind: 'local-unbound' }
	| { kind: 'none' }

export function resolveOriginBinding(
	origin: string | undefined,
): OriginBinding {
	if (!origin) return { kind: 'none' }
	const url = parseOrigin(origin)
	if (!url) return { kind: 'none' }

	const isProd = ENV.NODE_ENV === 'production'
	if (isProd && url.protocol !== 'https:') return { kind: 'none' }
	if (!isProd && url.protocol !== 'http:' && url.protocol !== 'https:') {
		return { kind: 'none' }
	}

	const hostname = url.hostname.toLowerCase()
	if (isLocalDevHost(hostname)) {
		return { kind: 'local-unbound' }
	}

	const suffix = `.${brandDomain()}`
	if (hostname === brandDomain()) return { kind: 'none' }
	if (hostname.endsWith(suffix)) {
		const subdomain = hostname.slice(0, -suffix.length)
		if (
			!subdomain ||
			subdomain.includes('.') ||
			RESERVED_SUBDOMAINS.has(subdomain)
		) {
			return { kind: 'none' }
		}
		return { kind: 'slug', slug: subdomain }
	}

	return { kind: 'custom', host: hostname }
}

export async function resolvePublishedOrganization(data: {
	slug?: string
	host?: string
}) {
	if (data.slug) {
		return (
			(await lookupOrganizationFromDatabase({ slug: data.slug })) ||
			lookupOrganizationFromApp({ slug: data.slug })
		)
	}

	if (data.host) {
		return (
			(await lookupOrganizationFromDatabase({ host: data.host })) ||
			lookupOrganizationFromApp({ host: data.host })
		)
	}

	return null
}

type ActiveOrganization =
	PublishedOrganization | z.infer<typeof activeOrganizationSchema>

/**
 * Why a lookup found nothing. `gone` is a confirmed answer (the App says 404,
 * or the id is malformed); `error` is every failure to get an answer (timeout,
 * non-OK, short token, bad body). Callers that must not drop work on a failed
 * lookup (an inbound STOP) retry on `error`.
 */
export type ActiveOrganizationLookup =
	| { status: 'active'; organization: ActiveOrganization }
	| { status: 'gone' }
	| { status: 'error' }

export async function findActiveOrganizationById(orgId: string) {
	const lookup = await lookupActiveOrganizationById(orgId)
	return lookup.status === 'active' ? lookup.organization : null
}

export async function lookupActiveOrganizationById(
	orgId: string,
): Promise<ActiveOrganizationLookup> {
	if (!TENANT_ORG_ID_PATTERN.test(orgId)) {
		return { status: 'gone' }
	}

	const token = getInternalCommandToken()
	const appUrl = appBaseUrl()
	if (appUrl) {
		// App owns the current org flags. A node-local control-plane copy may be
		// missing or stale, especially when App uses D1 or the org changes region.
		// Every failure below answers "not found", so each one logs why (see
		// `logLookupFailure`).
		const appHost = safeHost(appUrl)
		if (token.length < 16) {
			logLookupFailure('error', 'internal_command_token_missing_or_short', {
				appHost,
			})
			return { status: 'error' }
		}
		try {
			const params = new URLSearchParams({ orgId })
			const response = await fetchApp(
				`${appUrl}/resources/tenant-organization?${params}`,
				{
					headers: {
						Accept: 'application/json',
						Authorization: `Bearer ${token}`,
					},
					signal: AbortSignal.timeout(5_000),
				},
			)
			if (response.status === 404) return { status: 'gone' }
			if (!response.ok) {
				// 401/403 is a token mismatch with the App; anything else is the App
				// or the route misbehaving. They need different fixes.
				logLookupFailure(
					response.status === 401 || response.status === 403 ? 'error' : 'warn',
					response.status === 401 || response.status === 403
						? 'app_rejected_internal_command_token'
						: 'app_lookup_not_ok',
					{ status: response.status, appHost },
				)
				return { status: 'error' }
			}
			const parsed = activeOrganizationSchema.safeParse(await response.json())
			if (!parsed.success || parsed.data.id !== orgId) {
				logLookupFailure('warn', 'app_lookup_unexpected_body', { appHost })
				return { status: 'error' }
			}
			return { status: 'active', organization: parsed.data }
		} catch (error) {
			// Fail closed: do not authorize from stale metadata after an outage.
			const cause = (error as { cause?: { code?: unknown } } | null)?.cause
			logLookupFailure('warn', 'app_lookup_threw', {
				appHost,
				errorName: error instanceof Error ? error.name : typeof error,
				errorCode: typeof cause?.code === 'string' ? cause.code : undefined,
			})
			return { status: 'error' }
		}
	}

	const result = await queryOrganizationFromDatabase({ id: orgId })
	if (result.status === 'found') {
		return { status: 'active', organization: result.organization }
	}
	return { status: result.status === 'not_found' ? 'gone' : 'error' }
}

const activeOrganizationSchema = z.object({
	id: z.string().regex(TENANT_ORG_ID_PATTERN),
	slug: z.string().min(1),
	customDomain: z.string().nullable(),
	hasProvisionedDb: z.boolean(),
	dataRegion: z.enum(['us', 'ksa']),
	name: z.string().nullable().optional(),
})

export function organizationFromProvisionPayload(data: {
	orgId: string
	slug?: string
	customDomain?: string | null
	dataRegion?: string
}): PublishedOrganization | null {
	if (!data.slug || !data.dataRegion) return null
	return {
		id: data.orgId,
		slug: data.slug,
		customDomain: data.customDomain ?? null,
		hasProvisionedDb: true,
		dataRegion: data.dataRegion,
	}
}

export async function resolveOrganizationFromBinding(binding: OriginBinding) {
	if (binding.kind === 'slug') {
		return resolvePublishedOrganization({ slug: binding.slug })
	}
	if (binding.kind === 'custom') {
		return resolvePublishedOrganization({ host: binding.host })
	}
	return null
}

export async function resolveOrganizationFromOrigin(
	origin: string | undefined,
) {
	return resolveOrganizationFromBinding(resolveOriginBinding(origin))
}

/**
 * Bind send-code / verify to the browser Origin so a client cannot pick
 * another org's slug. Localhost (no subdomain) may fall back to body slug/host.
 */
export async function resolveOrganizationForBrowserAuth(
	origin: string | undefined,
	body: { slug?: string; host?: string },
) {
	if (origin && !(await isAllowedBrowserOrigin(origin))) {
		return null
	}

	const fromOrigin = await resolveOrganizationFromOrigin(origin)
	if (fromOrigin) {
		if (body.slug && body.slug.toLowerCase() !== fromOrigin.slug) {
			return null
		}
		if (
			body.host &&
			fromOrigin.customDomain &&
			body.host.toLowerCase() !== fromOrigin.customDomain
		) {
			return null
		}
		return fromOrigin
	}

	const isProd = ENV.NODE_ENV === 'production'
	if (!isProd && (body.slug || body.host)) {
		return resolvePublishedOrganization(body)
	}

	return null
}

export async function isAllowedBrowserOrigin(origin: string): Promise<boolean> {
	const cached = corsCache.get(origin)
	if (cached !== undefined) return cached

	const url = parseOrigin(origin)
	const isProd = ENV.NODE_ENV === 'production'
	const appHostname = `app.${brandDomain()}`
	const appUrl = parseOrigin(appBaseUrl())
	const isAppOrigin = Boolean(
		url &&
		(url.hostname === appHostname ||
			url.hostname === `admin.${brandDomain()}` ||
			(!isProd && url.hostname === `app.${getLocalDomain()}`) ||
			(!isProd && url.hostname === `admin.${getLocalDomain()}`) ||
			(!isProd && url.hostname === 'localhost') ||
			(appUrl && url.origin === appUrl.origin)),
	)

	if (isAppOrigin) {
		corsCache.set(origin, true)
		return true
	}

	const binding = resolveOriginBinding(origin)
	let allowed = false

	if (binding.kind === 'local-unbound') {
		allowed = ENV.NODE_ENV !== 'production'
	} else if (binding.kind === 'slug' || binding.kind === 'custom') {
		const organization = await resolveOrganizationFromBinding(binding)
		allowed = Boolean(
			organization && orgMatchesNodeRegion(organization.dataRegion),
		)
	}

	corsCache.set(origin, allowed)
	return allowed
}

export function isOperatorControlPlaneOrigin(origin: string) {
	const url = parseOrigin(origin)
	if (!url) return false
	const isProd = ENV.NODE_ENV === 'production'
	if (isProd && url.protocol !== 'https:') return false
	if (!isProd && url.protocol !== 'http:' && url.protocol !== 'https:') {
		return false
	}
	const hostname = url.hostname.toLowerCase()
	const domain = brandDomain()
	return (
		hostname === `app.${domain}` ||
		hostname === `admin.${domain}` ||
		(!isProd && hostname === `app.${getLocalDomain()}`) ||
		(!isProd && hostname === `admin.${getLocalDomain()}`)
	)
}

export async function isAllowedAnalyticsOrigin(origin: string) {
	if (isOperatorControlPlaneOrigin(origin)) return true
	return isAllowedBrowserOrigin(origin)
}

/**
 * The `Access-Control-Allow-Origin` value for a request: the request origin
 * when it is on the allowlist above, otherwise null (send no CORS header).
 */
export async function resolveCorsAllowOrigin(origin: string | null) {
	if (!origin) return null
	return (await isAllowedAnalyticsOrigin(origin)) ? origin : null
}

/** Test only: forget which lookup failures were already logged. */
export function resetLookupLogThrottleForTests() {
	lookupLastLoggedAt.clear()
}
