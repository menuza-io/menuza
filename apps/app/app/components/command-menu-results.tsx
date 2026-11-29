import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	highlightParts,
	MENU_SEARCH_KINDS,
	type MenuSearchKind,
	menuRecordPath,
	type OperatorSearchGuest,
	type OperatorSearchOrder,
	type RecentEntry,
} from '@repo/common/operator-search'
import { CommandGroup, CommandItem } from '@repo/ui/command'
import { Icon, type IconName } from '@repo/ui/icon'
import { type ReactNode } from 'react'
import {
	type CommandSearchState,
	type SearchGroupState,
} from '#app/hooks/use-command-search.ts'
import { formatMoney } from '#app/utils/orders/order-model.ts'

/** The value prefix of a server-matched row: cmdk's own filter never hides it. */
export const RECORD_VALUE_PREFIX = 'rec-'

export type ResultChip = 'orders' | 'guests' | MenuSearchKind

const MENU_ICONS: Record<MenuSearchKind, IconName> = {
	dishes: 'utensils',
	categories: 'folder',
	menus: 'list',
	optionGroups: 'layers',
	options: 'blocks',
}

/** The chips for the groups that answered with something, with their counts. */
export function resultChips(search: CommandSearchState): Array<{
	id: ResultChip
	total: number
}> {
	const chips: Array<{ id: ResultChip; total: number }> = []
	if (search.orders.status === 'ready' && search.orders.total > 0) {
		chips.push({ id: 'orders', total: search.orders.total })
	}
	if (search.guests.status === 'ready' && search.guests.total > 0) {
		chips.push({ id: 'guests', total: search.guests.total })
	}
	if (search.menu.status === 'ready') {
		for (const kind of MENU_SEARCH_KINDS) {
			const total = search.menu.groups[kind].total
			if (total > 0) chips.push({ id: kind, total })
		}
	}
	return chips
}

function Highlighted({ text, query }: { text: string; query: string }) {
	return (
		<>
			{highlightParts(text, query).map((part, index) =>
				part.match ? (
					<strong key={index} className="text-foreground font-semibold">
						{part.text}
					</strong>
				) : (
					<span key={index}>{part.text}</span>
				),
			)}
		</>
	)
}

function CouldNotSearch() {
	return (
		<p
			role="status"
			className="text-muted-foreground px-2 py-1.5 text-sm"
			data-testid="search-group-error"
		>
			<Trans>Couldn't search right now</Trans>
		</p>
	)
}

function ShowMore({
	value,
	label,
	onSelect,
}: {
	value: string
	label: ReactNode
	onSelect: () => void
}) {
	return (
		<CommandItem
			value={`${RECORD_VALUE_PREFIX}more-${value}`}
			onSelect={onSelect}
		>
			<Icon name="chevron-right" />
			<span className="text-muted-foreground">{label}</span>
		</CommandItem>
	)
}

/**
 * The Orders, Guests and Menu groups of the command menu (#225). `chip`
 * limits the list to one group; a group the member cannot read is absent, and
 * an unreachable region shows "Couldn't search right now" for orders and
 * guests only.
 */
export function SearchResultGroups({
	search,
	query,
	orgSlug,
	chip,
	onOpen,
}: {
	search: CommandSearchState
	query: string
	orgSlug: string
	chip: ResultChip | null
	onOpen: (entry: RecentEntry) => void
}) {
	const { _, i18n } = useLingui()
	const text = query.trim()
	const show = (id: ResultChip) => chip === null || chip === id
	const hashQuery = `#q=${encodeURIComponent(text)}`
	const ordersTotal =
		search.orders.status === 'ready' ? i18n.number(search.orders.total) : ''
	const guestsTotal =
		search.guests.status === 'ready' ? i18n.number(search.guests.total) : ''

	const orderRow = (order: OperatorSearchOrder) => {
		const dishes = order.dishes.join(', ')
		const more =
			order.moreDishes > 0 ? ` +${i18n.number(order.moreDishes)}` : ''
		const guest = order.contactName
		const label = `#${order.number}`
		return (
			<CommandItem
				key={order.id}
				value={`${RECORD_VALUE_PREFIX}order-${order.id}`}
				aria-label={[label, guest, dishes && `${dishes}${more}`]
					.filter(Boolean)
					.join(' · ')}
				onSelect={() =>
					onOpen({
						kind: 'order',
						id: order.id,
						label,
						href: `/${orgSlug}/orders/${encodeURIComponent(order.id)}`,
					})
				}
			>
				<Icon name="receipt" />
				<div className="flex min-w-0 flex-1 flex-col items-start">
					<span className="font-medium">
						<Highlighted text={label} query={text} />
						{guest ? (
							<span className="text-muted-foreground font-normal">
								{' · '}
								<Highlighted text={guest} query={text} />
							</span>
						) : null}
					</span>
					{dishes ? (
						<span className="text-muted-foreground w-full truncate text-xs">
							<Highlighted text={dishes} query={text} />
							{more}
						</span>
					) : null}
				</div>
				<span className="text-muted-foreground shrink-0 text-xs tabular-nums">
					{formatMoney(order.totalCents, order.currency, i18n.locale)}
				</span>
			</CommandItem>
		)
	}

	const guestRow = (guest: OperatorSearchGuest) => {
		const orderCount = i18n.number(guest.orderCount)
		return (
			<CommandItem
				key={guest.key}
				value={`${RECORD_VALUE_PREFIX}guest-${guest.key}`}
				aria-label={[guest.name, guest.phone, guest.email]
					.filter(Boolean)
					.join(' · ')}
				onSelect={() =>
					onOpen({
						kind: 'guest',
						id: guest.key,
						label: guest.name,
						href: `/${orgSlug}/customers/${encodeURIComponent(guest.key)}`,
					})
				}
			>
				<Icon name="user" />
				<div className="flex min-w-0 flex-1 flex-col items-start">
					<span className="font-medium">
						<Highlighted text={guest.name} query={text} />
					</span>
					{guest.phone || guest.email ? (
						<span className="text-muted-foreground w-full truncate text-xs">
							{guest.phone ? (
								<Highlighted text={guest.phone} query={text} />
							) : null}
							{guest.phone && guest.email ? ' · ' : null}
							{guest.email ? (
								<Highlighted text={guest.email} query={text} />
							) : null}
						</span>
					) : null}
				</div>
				{guest.orderCount > 0 ? (
					<span className="text-muted-foreground shrink-0 text-xs tabular-nums">
						<Trans>{orderCount} orders</Trans>
					</span>
				) : null}
			</CommandItem>
		)
	}

	const regional = <T,>(
		state: SearchGroupState<T>,
		render: (
			state: Extract<SearchGroupState<T>, { status: 'ready' }>,
		) => ReactNode,
	) => {
		if (state.status === 'error') return <CouldNotSearch />
		if (state.status !== 'ready') return null
		return render(state)
	}

	const menuHeadings: Record<MenuSearchKind, string> = {
		dishes: _(msg`Dishes`),
		categories: _(msg`Categories`),
		menus: _(msg`Menus`),
		optionGroups: _(msg`Option groups`),
		options: _(msg`Options`),
	}
	const menuListPath: Record<MenuSearchKind, string> = {
		dishes: '/menu/items',
		categories: '/menu/categories',
		menus: '/menu/menus',
		optionGroups: '/menu/modifiers',
		options: '/menu/options',
	}

	return (
		<>
			{show('orders') &&
			(search.orders.status === 'ready' || search.orders.status === 'error') ? (
				<CommandGroup
					heading={_(msg`Orders`)}
					data-testid="search-group-orders"
				>
					{regional(search.orders, (ready) =>
						ready.items.length === 0 ? null : (
							<>
								{ready.items.map(orderRow)}
								{ready.total > ready.items.length ? (
									<ShowMore
										value="orders"
										label={<Trans>Show all {ordersTotal} orders</Trans>}
										onSelect={() =>
											onOpen({
												kind: 'command',
												id: `/${orgSlug}/orders?tab=history`,
												label: _(msg`Orders`),
												// The text rides in the fragment: it never leaves the browser.
												href: `/${orgSlug}/orders?tab=history${hashQuery}`,
											})
										}
									/>
								) : null}
							</>
						),
					)}
				</CommandGroup>
			) : null}
			{show('guests') &&
			(search.guests.status === 'ready' || search.guests.status === 'error') ? (
				<CommandGroup
					heading={_(msg`Guests`)}
					data-testid="search-group-guests"
				>
					{regional(search.guests, (ready) =>
						ready.items.length === 0 ? null : (
							<>
								{ready.items.map(guestRow)}
								{ready.total > ready.items.length ? (
									<ShowMore
										value="guests"
										label={<Trans>Show all {guestsTotal} guests</Trans>}
										onSelect={() =>
											onOpen({
												kind: 'command',
												id: `/${orgSlug}/customers`,
												label: _(msg`Customers`),
												href: `/${orgSlug}/customers${hashQuery}`,
											})
										}
									/>
								) : null}
							</>
						),
					)}
				</CommandGroup>
			) : null}
			{search.menu.status === 'ready'
				? MENU_SEARCH_KINDS.filter(
						(kind) =>
							show(kind) &&
							search.menu.status === 'ready' &&
							search.menu.groups[kind].items.length > 0,
					).map((kind) => {
						if (search.menu.status !== 'ready') return null
						const group = search.menu.groups[kind]
						const menuTotal = i18n.number(group.total)
						const menuHeading = menuHeadings[kind]
						return (
							<CommandGroup
								key={kind}
								heading={menuHeadings[kind]}
								data-testid={`search-group-${kind}`}
							>
								{group.items.map((row) => (
									<CommandItem
										key={row.id}
										value={`${RECORD_VALUE_PREFIX}${kind}-${row.id}`}
										aria-label={row.name}
										onSelect={() =>
											onOpen({
												kind,
												id: row.id,
												label: row.name,
												href: `/${orgSlug}${menuRecordPath(kind, row.id)}`,
											})
										}
									>
										<Icon name={MENU_ICONS[kind]} />
										<span className="min-w-0 flex-1 truncate">
											<Highlighted text={row.name} query={text} />
										</span>
									</CommandItem>
								))}
								{group.total > group.items.length ? (
									<ShowMore
										value={kind}
										label={
											<Trans>
												Show all {menuTotal} in {menuHeading}
											</Trans>
										}
										onSelect={() =>
											onOpen({
												kind: 'command',
												id: `/${orgSlug}${menuListPath[kind]}`,
												label: menuHeadings[kind],
												href: `/${orgSlug}${menuListPath[kind]}`,
											})
										}
									/>
								) : null}
							</CommandGroup>
						)
					})
				: null}
		</>
	)
}

/** The count chips above the results: tap one to filter the list to that group. */
export function ResultChips({
	chips,
	active,
	onChange,
}: {
	chips: Array<{ id: ResultChip; total: number }>
	active: ResultChip | null
	onChange: (chip: ResultChip | null) => void
}) {
	const { _, i18n } = useLingui()
	if (chips.length === 0) return null
	const labels: Record<ResultChip, string> = {
		orders: _(msg`Orders`),
		guests: _(msg`Guests`),
		dishes: _(msg`Dishes`),
		categories: _(msg`Categories`),
		menus: _(msg`Menus`),
		optionGroups: _(msg`Option groups`),
		options: _(msg`Options`),
	}
	return (
		<div
			role="group"
			aria-label={_(msg`Filter results`)}
			className="flex flex-wrap gap-1.5 px-2 pt-2"
			data-testid="search-chips"
		>
			{chips.map((chip) => (
				<button
					key={chip.id}
					type="button"
					aria-pressed={active === chip.id}
					onClick={() => onChange(active === chip.id ? null : chip.id)}
					className="bg-muted text-muted-foreground hover:text-foreground aria-pressed:bg-primary aria-pressed:text-primary-foreground rounded-full px-2.5 py-0.5 text-xs font-medium"
				>
					{labels[chip.id]}{' '}
					<span className="tabular-nums">{i18n.number(chip.total)}</span>
				</button>
			))}
		</div>
	)
}
