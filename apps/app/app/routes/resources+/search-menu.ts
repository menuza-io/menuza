import { isSearchableQuery } from '@repo/common/operator-search'
import { type LoaderFunctionArgs } from 'react-router'
import { requireMenuRead } from '#app/utils/menu/access.server.ts'
import { searchMenuRecords } from '#app/utils/menu/search.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'

/**
 * The command menu's Menu group (#225): dishes, categories, menus, option
 * groups and options matching the typed text. Menu records hold no guest data,
 * so this is the one search that runs in the App; orders and guests are
 * searched browser-direct in the region and never reach this route. 403 means
 * the member has no menu grant and the group is simply not shown.
 */
export async function loader({ request }: LoaderFunctionArgs) {
	const url = new URL(request.url)
	const organization = await requireUserOrganization(
		request,
		url.searchParams.get('orgSlug') ?? '',
		{ id: true },
	)
	await requireMenuRead(request, organization.id)
	const q = (url.searchParams.get('q') ?? '').slice(0, 120)
	if (!isSearchableQuery(q)) {
		return Response.json(
			{ error: 'query_too_short' },
			{ status: 400, headers: { 'Cache-Control': 'private, no-store' } },
		)
	}
	const groups = await searchMenuRecords(organization.id, q)
	return Response.json(
		{ groups },
		{ headers: { 'Cache-Control': 'private, no-store' } },
	)
}
