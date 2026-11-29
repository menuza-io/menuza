import {
	OPERATOR_SEARCH_MIN_QUERY,
	type OperatorSearchGuest,
	type OperatorSearchOrder,
	type OperatorSearchType,
	summarizeOrderDishes,
} from '@repo/common/operator-search'
import { getTenantDb } from '@repo/tenant-db'

import { queryOrderHistory } from './order-history-service.ts'
import {
	DEFAULT_LAPSED_DAYS,
	listPeople,
	type PeopleAccess,
} from './people-service.ts'
import { type PeopleLocationScope } from './people-stats.ts'

type Group<T> = { total: number; items: T[] }

export type OperatorSearchResults = {
	orders?: Group<OperatorSearchOrder>
	guests?: Group<OperatorSearchGuest>
}

/**
 * Runs the command menu's search in the regional tenant database (#225). It
 * reuses the Orders history query (`queryOrderHistory`: order number, guest
 * name, phone, dish) and the Customers list query (`listPeople`: name, phone,
 * email), so a hit here is exactly a hit on those pages. Only the types the
 * token was granted arrive in `types`; the others are neither searched nor
 * returned.
 *
 * Location scope: `locationIds` is the token's (the member's scope; null is
 * every location) and is the only way a scope can widen. `locationId` (the
 * location the app follows) narrows within it: outside the scope it is dropped
 * and the scope applies. Orders are filtered by their location; guests are the
 * people with an order or visit at those locations (the Customers list itself
 * stays organization-wide, search follows the scope).
 */
export async function searchOperatorRecords(input: {
	orgId: string
	actorId: string
	q: string
	types: readonly OperatorSearchType[]
	locationIds: PeopleLocationScope
	locationId: string | null
	limit: number
}): Promise<OperatorSearchResults> {
	const q = input.q.trim()
	if (q.length < OPERATOR_SEARCH_MIN_QUERY || input.types.length === 0) {
		return {}
	}
	const narrowed =
		input.locationId &&
		(input.locationIds === null || input.locationIds.includes(input.locationId))
			? input.locationId
			: null
	const results: OperatorSearchResults = {}
	await Promise.all([
		input.types.includes('orders')
			? searchOrders({ ...input, q, narrowed }).then((group) => {
					results.orders = group
				})
			: null,
		input.types.includes('guests')
			? searchGuests({ ...input, q, narrowed }).then((group) => {
					results.guests = group
				})
			: null,
	])
	return results
}

async function searchOrders(input: {
	orgId: string
	q: string
	locationIds: PeopleLocationScope
	narrowed: string | null
	limit: number
}): Promise<Group<OperatorSearchOrder>> {
	const history = await queryOrderHistory({
		orgId: input.orgId,
		locationIds: input.locationIds,
		query: {
			q: input.q,
			limit: input.limit,
			...(input.narrowed ? { locationId: input.narrowed } : {}),
		},
		canSearchCard: false,
	})
	if (!history.ok) return { total: 0, items: [] }
	return {
		total: history.data.totalCount,
		items: history.data.orders.map((order) => {
			const { dishes, moreDishes } = summarizeOrderDishes(order.lines)
			return {
				id: order.id,
				number: order.number,
				status: order.status,
				fulfillment: order.fulfillment,
				createdAt: order.createdAt?.getTime() ?? 0,
				currency: order.currency,
				totalCents: order.totalCents,
				contactName: order.contactName,
				locationId: order.locationId,
				isTest: order.isTest === true,
				dishes,
				moreDishes,
			}
		}),
	}
}

async function searchGuests(input: {
	orgId: string
	actorId: string
	q: string
	locationIds: PeopleLocationScope
	narrowed: string | null
	limit: number
}): Promise<Group<OperatorSearchGuest>> {
	// Guests are the Customers facet only (the customer read grant): no
	// reservation-guest facet, so no allergy, notes or sensitive tags either.
	const access: PeopleAccess = {
		actorId: input.actorId,
		customers: true,
		dining: 'none',
		canUpdateCustomers: false,
		canUpdateDining: false,
		canDelete: false,
	}
	const scope: PeopleLocationScope = input.narrowed
		? [input.narrowed]
		: input.locationIds
	const db = await getTenantDb(input.orgId)
	const page = await listPeople(db, access, {
		q: input.q,
		sort: 'recent',
		limit: input.limit,
		lapsedDays: DEFAULT_LAPSED_DAYS,
		locationIds: scope,
		inLocationScope: true,
	})
	return {
		total: page.total,
		items: page.people.map((person) => ({
			key: person.key,
			name: person.name,
			phone: person.phone,
			email: person.email,
			orderCount: person.orders?.count ?? 0,
			lastOrderAt: person.orders?.lastOrderAt ?? null,
		})),
	}
}
