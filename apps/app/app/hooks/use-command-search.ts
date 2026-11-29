import {
	isContactLikeQuery,
	isSearchableQuery,
	type MenuSearchResponse,
	menuSearchResponseSchema,
	type OperatorSearchGuest,
	type OperatorSearchOrder,
	operatorSearchResponseSchema,
} from '@repo/common/operator-search'
import { useEffect, useState } from 'react'
import {
	OperatorRequestError,
	useOperatorClient,
} from '#app/hooks/use-operator-client.ts'

/** Wait this long after the last keystroke before searching. */
export const COMMAND_SEARCH_DEBOUNCE_MS = 250

export type SearchGroupState<T> =
	| { status: 'idle' }
	| { status: 'loading' }
	/** The member has no grant for this group: not searched, not shown. */
	| { status: 'denied' }
	| { status: 'error' }
	| { status: 'ready'; total: number; items: T[] }

export type MenuGroups = MenuSearchResponse['groups']

export type MenuSearchState =
	| { status: 'idle' }
	| { status: 'loading' }
	| { status: 'denied' }
	| { status: 'error' }
	| { status: 'ready'; groups: MenuGroups }

export type CommandSearchState = {
	/** The typed text is long enough to have started a search. */
	active: boolean
	menu: MenuSearchState
	orders: SearchGroupState<OperatorSearchOrder>
	guests: SearchGroupState<OperatorSearchGuest>
}

const IDLE: CommandSearchState = {
	active: false,
	menu: { status: 'idle' },
	orders: { status: 'idle' },
	guests: { status: 'idle' },
}

/**
 * The command menu's record search (#225). Starts at two characters, waits for
 * a pause in typing and cancels the previous request when the text changes.
 *
 *  - Orders and guests: browser-direct to the regional node with the member's
 *    own `search` token. The App is only asked for the token (no text), so the
 *    typed text and the results never reach it. A group the token was not
 *    granted comes back absent and is `denied` (not shown); an unreachable
 *    region is `error` for those groups only.
 *  - Menu: the App's `/resources/search-menu`. Text that looks like a phone
 *    number or an email is never sent there: it can only be a guest lookup.
 *
 * `locationId` is the location the app follows (`all` for none): the region
 * narrows within the member's scope with it, never beyond.
 */
export function useCommandSearch({
	open,
	query,
	orgSlug,
	locationId,
}: {
	open: boolean
	query: string
	orgSlug: string | undefined
	locationId: string
}): CommandSearchState {
	const [state, setState] = useState<CommandSearchState>(IDLE)
	const { request } = useOperatorClient(
		orgSlug ?? '',
		'/operator/search',
		'search-token',
	)

	useEffect(() => {
		const text = query.trim()
		if (!open || !orgSlug || !isSearchableQuery(text)) {
			setState(IDLE)
			return
		}
		const controller = new AbortController()
		const { signal } = controller
		const sendsToApp = !isContactLikeQuery(text)
		const timer = setTimeout(() => {
			setState({
				active: true,
				menu: sendsToApp ? { status: 'loading' } : { status: 'idle' },
				orders: { status: 'loading' },
				guests: { status: 'loading' },
			})
			if (sendsToApp) void searchMenu()
			void searchRegion()
		}, COMMAND_SEARCH_DEBOUNCE_MS)

		function patch(next: Partial<CommandSearchState>) {
			if (!signal.aborted) setState((prev) => ({ ...prev, ...next }))
		}

		async function searchMenu() {
			try {
				const params = new URLSearchParams({ orgSlug: orgSlug!, q: text })
				const response = await fetch(`/resources/search-menu?${params}`, {
					signal,
				})
				if (response.status === 403 || response.status === 404) {
					return patch({ menu: { status: 'denied' } })
				}
				if (!response.ok) return patch({ menu: { status: 'error' } })
				const parsed = menuSearchResponseSchema.parse(await response.json())
				patch({ menu: { status: 'ready', groups: parsed.groups } })
			} catch {
				if (!signal.aborted) patch({ menu: { status: 'error' } })
			}
		}

		async function searchRegion() {
			try {
				const params = new URLSearchParams({ q: text })
				if (locationId && locationId !== 'all') {
					params.set('locationId', locationId)
				}
				const raw = await request(`?${params}`, { signal, readOnly: true })
				const { results } = operatorSearchResponseSchema.parse(raw)
				patch({
					orders: results.orders
						? { status: 'ready', ...results.orders }
						: { status: 'denied' },
					guests: results.guests
						? { status: 'ready', ...results.guests }
						: { status: 'denied' },
				})
			} catch (error) {
				if (signal.aborted) return
				if (
					error instanceof OperatorRequestError &&
					error.code === 'authorization_failed' &&
					(error.status === 403 || error.status === 404)
				) {
					return patch({
						orders: { status: 'denied' },
						guests: { status: 'denied' },
					})
				}
				patch({ orders: { status: 'error' }, guests: { status: 'error' } })
			}
		}

		return () => {
			clearTimeout(timer)
			controller.abort()
		}
	}, [open, query, orgSlug, locationId, request])

	return state
}
