import { requireUserId } from '@repo/auth'
import {
	db,
	eq,
	inArray,
	WebsitePage,
	WebsitePageSection,
} from '@repo/database'
import { type LoaderFunctionArgs } from 'react-router'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	ORG_PERMISSIONS,
	requireUserWithOrganizationPermission,
} from '#app/utils/organization/permissions.server.ts'
import {
	buildPageTransfer,
	PAGE_TRANSFER_MAX_PAGES,
	PAGE_TRANSFER_MAX_SECTIONS,
	serializePageTransfer,
	type PageTransferError,
} from '#app/utils/website/page-transfer.server.ts'

const EXPORT_ERRORS: Record<PageTransferError, string> = {
	invalid: 'There are no pages to export.',
	too_many_pages: `This site has more than ${PAGE_TRANSFER_MAX_PAGES} pages, more than one export file can hold. Export fewer pages at a time with ?page=<pageId>.`,
	too_many_sections: `A page has more than ${PAGE_TRANSFER_MAX_SECTIONS} sections, more than the export file can hold. Remove sections or split the page.`,
	section_too_large:
		'A section holds more data than the export file allows. Shorten its content and try again.',
	too_large:
		'The pages hold more data than one export file can hold. Export fewer pages at a time with ?page=<pageId>.',
}

/**
 * Downloads the sections of every page (or the pages named in `?page=`) as
 * portable JSON. Header and footer, form submissions and media files are not
 * included. A site too big for one file gets a plain-text reason instead of a
 * file the importer would refuse.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
	await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
	})
	await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.READ_WEBSITE_ANY,
	)
	const only = new URL(request.url).searchParams.getAll('page')
	const pages = (
		await db
			.select({
				id: WebsitePage.id,
				title: WebsitePage.title,
				slug: WebsitePage.slug,
			})
			.from(WebsitePage)
			.where(eq(WebsitePage.organizationId, organization.id))
			.orderBy(WebsitePage.position)
	).filter((page) => only.length === 0 || only.includes(page.id))
	const sections = pages.length
		? await db
				.select({
					pageId: WebsitePageSection.pageId,
					type: WebsitePageSection.type,
					config: WebsitePageSection.config,
					position: WebsitePageSection.position,
				})
				.from(WebsitePageSection)
				.where(
					inArray(
						WebsitePageSection.pageId,
						pages.map((page) => page.id),
					),
				)
		: []
	const transfer = buildPageTransfer(
		pages.map((page) => ({
			title: page.title,
			slug: page.slug,
			sections: sections.filter((section) => section.pageId === page.id),
		})),
	)
	const serialized = serializePageTransfer(transfer)
	if (!serialized.ok) {
		return new Response(EXPORT_ERRORS[serialized.error], {
			status: 422,
			headers: { 'content-type': 'text/plain; charset=utf-8' },
		})
	}
	return new Response(serialized.json, {
		headers: {
			'content-type': 'application/json',
			'content-disposition': `attachment; filename="${organization.slug}-pages.json"`,
			'x-content-type-options': 'nosniff',
		},
	})
}
