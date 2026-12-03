import { solidEmailTheme } from '@repo/common/email-theme'
import {
	and,
	asc,
	db,
	eq,
	Organization,
	OrganizationMenuItem,
} from '@repo/database'
import { isValidRasterBytes } from '@repo/storage'
import { buildEmailBranding } from '#app/utils/email-branding.server.ts'
import { getSignedGetRequestInfoAsync } from '#app/utils/storage.server.ts'
import {
	renderPreviewSvg,
	type PreviewInput,
	type PreviewKind,
	type PreviewLocale,
} from './preview.ts'

const MAX_LOGO_BYTES = 300 * 1024
const RASTER_TYPES = new Set([
	'image/png',
	'image/jpeg',
	'image/webp',
	'image/gif',
])
const MAX_CACHED = 200

export type PreviewSource = {
	organizationName: string
	logoKey: string | null
	siteTheme: string | null
	dishes: string[]
	colors: PreviewInput['colors']
}

/**
 * What the preview is built from: the organization's name, logo key, published
 * theme and the first dish names of its menu. Control-plane business data
 * only; a guest is never read.
 */
export async function loadPreviewSource(
	organizationId: string,
): Promise<PreviewSource | null> {
	const [org] = await db
		.select({
			name: Organization.name,
			siteIconKey: Organization.siteIconKey,
			siteTheme: Organization.siteTheme,
		})
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	if (!org) return null
	const dishes = await db
		.select({ name: OrganizationMenuItem.displayName })
		.from(OrganizationMenuItem)
		.where(
			and(
				eq(OrganizationMenuItem.organizationId, organizationId),
				eq(OrganizationMenuItem.availabilityStatus, 'available'),
			),
		)
		.orderBy(asc(OrganizationMenuItem.position))
		.limit(3)
	const theme = solidEmailTheme(
		buildEmailBranding({
			name: org.name,
			siteIconKey: org.siteIconKey,
			siteTheme: org.siteTheme,
			siteFooterConfig: null,
		}),
	)
	return {
		organizationName: org.name,
		logoKey: org.siteIconKey,
		siteTheme: org.siteTheme,
		dishes: dishes.map((dish) => dish.name).filter(Boolean),
		colors: {
			background: theme.background,
			card: theme.card,
			foreground: theme.foreground,
			mutedForeground: theme.mutedForeground,
			primary: theme.primary,
			primaryForeground: theme.primaryForeground,
			border: theme.border,
		},
	}
}

/** Changes whenever anything the preview shows changes: the cache key. */
export async function previewVersion(
	source: PreviewSource,
	kind: PreviewKind,
	locale: PreviewLocale,
): Promise<string> {
	const text = JSON.stringify([
		kind,
		locale,
		source.organizationName,
		source.logoKey,
		source.siteTheme,
		source.dishes,
	])
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(text),
	)
	return [...new Uint8Array(digest)]
		.slice(0, 8)
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('')
}

export type LogoFetcher = (
	logoKey: string,
	organizationId: string,
) => Promise<string | null>

/** The logo as a data URI (a preview image cannot load other files), or null. */
export const fetchLogoDataUri: LogoFetcher = async (
	logoKey,
	organizationId,
) => {
	try {
		const { url, headers } = await getSignedGetRequestInfoAsync(
			logoKey,
			organizationId,
		)
		const response = await fetch(url, { headers, redirect: 'manual' })
		if (!response.ok) return null
		const type = response.headers.get('content-type')?.split(';')[0]?.trim()
		if (!type || !RASTER_TYPES.has(type)) return null
		const bytes = await response.arrayBuffer()
		if (bytes.byteLength > MAX_LOGO_BYTES || !isValidRasterBytes(bytes)) {
			return null
		}
		let binary = ''
		for (const byte of new Uint8Array(bytes))
			binary += String.fromCharCode(byte)
		return `data:${type};base64,${btoa(binary)}`
	} catch {
		return null
	}
}

const cache = new Map<string, string>()

export function clearPreviewCache() {
	cache.clear()
}

/**
 * The preview image for an organization, cached by its version so it is
 * rendered once and refreshed the moment the name, logo, theme or dishes
 * change.
 */
export async function getPreview({
	organizationId,
	kind,
	locale,
	fetchLogo = fetchLogoDataUri,
}: {
	organizationId: string
	kind: PreviewKind
	locale: PreviewLocale
	fetchLogo?: LogoFetcher
}): Promise<{ svg: string; version: string; cached: boolean } | null> {
	const source = await loadPreviewSource(organizationId)
	if (!source) return null
	const version = await previewVersion(source, kind, locale)
	const key = `${organizationId}:${version}`
	const hit = cache.get(key)
	if (hit) return { svg: hit, version, cached: true }
	const logoDataUri = source.logoKey
		? await fetchLogo(source.logoKey, organizationId)
		: null
	const svg = renderPreviewSvg({
		kind,
		locale,
		organizationName: source.organizationName,
		logoDataUri,
		dishes: source.dishes,
		colors: source.colors,
	})
	if (cache.size >= MAX_CACHED) {
		const oldest = cache.keys().next().value
		if (oldest !== undefined) cache.delete(oldest)
	}
	cache.set(key, svg)
	return { svg, version, cached: false }
}
