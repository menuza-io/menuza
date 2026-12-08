import { isModuleKey } from '@repo/common/modules'
import { type LoaderFunctionArgs } from 'react-router'
import {
	getPreview,
	loadPreviewSource,
	previewVersion,
} from '#app/utils/modules/preview.server.ts'
import {
	isPreviewKind,
	MODULE_PREVIEW_KIND,
	type PreviewKind,
	type PreviewLocale,
} from '#app/utils/modules/preview.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'

/**
 * `GET /:orgSlug/module-preview/:kind?lng=en|ar&v=<version>` (#326): the
 * restaurant's own branded preview of a feature, as an SVG image. `:kind` is a
 * module key or a preview kind. Built from the organization's logo, theme and
 * name with sample dishes and names only, cached by version; a request without the
 * current version is redirected to it, so a branding change shows at once.
 * Members of the organization only.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
	})
	const raw = params.kind ?? ''
	const kind: PreviewKind | null = isModuleKey(raw)
		? MODULE_PREVIEW_KIND[raw]
		: isPreviewKind(raw)
			? raw
			: null
	if (!kind) throw new Response('Not Found', { status: 404 })
	const url = new URL(request.url)
	const locale: PreviewLocale =
		url.searchParams.get('lng') === 'ar' ? 'ar' : 'en'

	const source = await loadPreviewSource(organization.id)
	if (!source) throw new Response('Not Found', { status: 404 })
	const current = await previewVersion(source, kind, locale)
	if (url.searchParams.get('v') !== current) {
		url.searchParams.set('v', current)
		return new Response(null, {
			status: 302,
			headers: {
				Location: `${url.pathname}${url.search}`,
				'Cache-Control': 'private, no-store',
			},
		})
	}
	const preview = await getPreview({
		organizationId: organization.id,
		kind,
		locale,
	})
	if (!preview) throw new Response('Not Found', { status: 404 })
	return new Response(preview.svg, {
		headers: {
			'Content-Type': 'image/svg+xml; charset=utf-8',
			'Cache-Control': 'private, max-age=31536000, immutable',
			ETag: `"${preview.version}"`,
			'X-Content-Type-Options': 'nosniff',
			'Content-Security-Policy':
				"default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox",
		},
	})
}
