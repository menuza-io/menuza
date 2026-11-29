import { Hono } from 'hono'
import { z } from 'zod'

import {
	OPERATOR_SEARCH_MAX_QUERY,
	OPERATOR_SEARCH_MIN_QUERY,
	OPERATOR_SEARCH_PER_TYPE,
	OPERATOR_SEARCH_TYPES,
	type OperatorSearchType,
} from '@repo/common/operator-search'

import { handleRouteError, json, readQuery } from '../lib/http.ts'
import { ensureActiveOrgInNodeRegion } from '../lib/reservations-guard.ts'
import { readPeopleLocationIds } from '../services/people-stats.ts'
import { searchOperatorRecords } from '../services/operator-search-service.ts'
import { authenticateOperator } from './operator.ts'

/**
 * `GET /operator/search?q=&types=orders,guests&locationId=` (#225): what the
 * command menu searches, run in the region so the text a person types (a guest
 * name, phone or email) and every result stay between their browser and this
 * node, never the US App. The App only mints the short-lived `search` token and
 * says, by claim, which groups the member may read:
 *  - `searchOrders`: the Orders grant (menu read, the same as the orders token);
 *  - `searchGuests`: the customer read grant (the Customers facet).
 * A group without its claim is not searched and not in the answer. The token's
 * `locationIds` (the member's location scope, never the request) limits both
 * groups; `locationId` narrows further to the one location the app follows and
 * can never widen the scope. At most five rows per group, with the count.
 */
export const operatorSearchRoutes = new Hono()

const searchQuerySchema = z.object({
	q: z.string().trim().max(OPERATOR_SEARCH_MAX_QUERY),
	types: z
		.string()
		.max(100)
		.optional()
		.transform((value) =>
			(value ?? OPERATOR_SEARCH_TYPES.join(','))
				.split(',')
				.map((entry) => entry.trim())
				.filter((entry): entry is OperatorSearchType =>
					(OPERATOR_SEARCH_TYPES as readonly string[]).includes(entry),
				),
		),
	locationId: z.string().trim().min(1).max(100).optional(),
})

operatorSearchRoutes.get('/', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, 'search')
	} catch (response) {
		return response as Response
	}
	const query = readQuery(c, searchQuerySchema)
	if ('error' in query) return query.error
	if (query.data.q.length < OPERATOR_SEARCH_MIN_QUERY) {
		return json(
			{ error: 'query_too_short', message: 'Type at least 2 characters.' },
			400,
		)
	}
	const orgErr = await ensureActiveOrgInNodeRegion({ orgId: auth.orgId })
	if (orgErr) return orgErr

	const granted: Record<OperatorSearchType, boolean> = {
		orders: auth.searchOrders === true,
		guests: auth.searchGuests === true,
	}
	const types = [...new Set(query.data.types)].filter((type) => granted[type])
	try {
		const results = await searchOperatorRecords({
			orgId: auth.orgId,
			actorId: auth.sub ?? 'operator',
			q: query.data.q,
			types,
			locationIds: readPeopleLocationIds(auth as Record<string, unknown>),
			locationId: query.data.locationId ?? null,
			limit: OPERATOR_SEARCH_PER_TYPE,
		})
		return json({ ok: true, results })
	} catch (error) {
		return handleRouteError(error)
	}
})
