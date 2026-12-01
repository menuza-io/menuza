import { type MessageDescriptor } from '@lingui/core'
import { Trans, msg, t } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import {
	parseRecents,
	pushRecent,
	type RecentEntry,
} from '@repo/common/operator-search'
import {
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandShortcut,
	Command,
} from '@repo/ui/command'
import { Icon, type IconName } from '@repo/ui/icon'
import { useEffect, useState, useCallback } from 'react'
import { useRouteLoaderData, useFetcher, useNavigate } from 'react-router'
import {
	RECORD_VALUE_PREFIX,
	ResultChips,
	type ResultChip,
	resultChips,
	SearchResultGroups,
} from '#app/components/command-menu-results.tsx'
import { useOptionalHelp } from '#app/components/help/help-context.tsx'
import { useCommandSearch } from '#app/hooks/use-command-search.ts'
import { type loader as rootLoader } from '#app/root.tsx'
import {
	HIDDEN_PRINT_SHOP_NAV,
	type PrintShopNavAccess,
} from '#app/utils/print/nav.ts'
import {
	HIDDEN_QR_ORDERING_NAV,
	type QrOrderingNavAccess,
} from '#app/utils/qr/nav.ts'
import {
	HIDDEN_STAFFING_NAV,
	type StaffingNavAccess,
} from '#app/utils/staffing/nav.ts'

interface NavigationCommand {
	label: MessageDescriptor
	url: string
	icon: IconName
	/** Sub-section names, so typing "time clock" still finds Staff. */
	keywords?: MessageDescriptor[]
}

/** The descriptors whose access flag is true. */
function allowed(
	entries: ReadonlyArray<readonly [MessageDescriptor, boolean]>,
): MessageDescriptor[] {
	return entries.filter(([, ok]) => ok).map(([label]) => label)
}

/**
 * The sidebar's main sections as palette entries, behind the same permission
 * checks as `visibleNavMain` in `app-sidebar.tsx`. Keep the two in step.
 */
export function getNavigationCommands({
	orgSlug,
	permissions,
	staffingNav,
	printShopNav = HIDDEN_PRINT_SHOP_NAV,
	qrOrderingNav = HIDDEN_QR_ORDERING_NAV,
}: {
	orgSlug: string
	permissions: ReadonlyArray<{ action: string; entity: string }>
	staffingNav: StaffingNavAccess
	printShopNav?: PrintShopNavAccess
	qrOrderingNav?: QrOrderingNavAccess
}): NavigationCommand[] {
	const can = (action: string, entity: string) =>
		permissions.some(
			(permission) =>
				permission.action === action && permission.entity === entity,
		)
	const canReadWebsite = can('read', 'website')
	const canReadPhoneAgent = can('read', 'phone_agent')
	const canReadPhoneCalls = can('read', 'phone_call')
	const canReadCampaigns = can('read', 'campaign')
	const canReadAutomations = can('read', 'automation')
	const canReadAnnouncements = can('read', 'announcement')
	const staffUrl = (
		[
			['team', staffingNav.team],
			['timeclock', staffingNav.timeclock],
			['schedule', staffingNav.schedule],
			['labor', staffingNav.labor],
			['hiring', staffingNav.hiring],
		] as const
	).find(([, allowed]) => allowed)?.[0]

	const commands: Array<NavigationCommand | false> = [
		{ label: msg`Dashboard`, url: `/${orgSlug}`, icon: 'layout-grid' },
		{ label: msg`Reports`, url: `/${orgSlug}/reports`, icon: 'trending-up' },
		{ label: msg`Notes`, url: `/${orgSlug}/notes`, icon: 'folder' },
		{ label: msg`Media library`, url: `/${orgSlug}/media`, icon: 'image' },
		{ label: msg`Customers`, url: `/${orgSlug}/customers`, icon: 'users' },
		{ label: msg`Chat`, url: `/${orgSlug}/chat`, icon: 'message-circle' },
		(canReadWebsite || canReadPhoneCalls) && {
			label: msg`Mailbox`,
			url: `/${orgSlug}/mailbox`,
			icon: 'mail',
		},
		(canReadCampaigns || canReadAutomations || printShopNav.visible) && {
			label: msg`Marketing`,
			url: `/${orgSlug}/marketing`,
			icon: 'send',
			keywords: allowed([
				[msg`Broadcasts`, canReadCampaigns],
				[msg`Automations`, canReadAutomations],
				[msg`Print shop`, printShopNav.visible],
			]),
		},
		qrOrderingNav.visible && {
			label: msg`QR tables`,
			url: `/${orgSlug}/settings/qr-tables`,
			icon: 'utensils',
		},
		printShopNav.visible && {
			label: msg`Print shop`,
			url: `/${orgSlug}/marketing/print`,
			icon: 'printer',
		},
		(canReadPhoneAgent || canReadPhoneCalls) && {
			label: msg`Phone agent`,
			// People who can only see calls land on Calls, not Setup.
			url: canReadPhoneAgent
				? `/${orgSlug}/phone-agent`
				: `/${orgSlug}/phone-agent/calls`,
			icon: 'phone',
			keywords: allowed([
				[msg`Calls`, canReadPhoneCalls],
				[msg`Setup`, canReadPhoneAgent],
				[msg`Knowledge`, canReadPhoneAgent],
				[msg`Call flow`, canReadPhoneAgent],
			]),
		},
		staffingNav.visible && {
			label: msg`Staff`,
			url: staffUrl ? `/${orgSlug}/staff/${staffUrl}` : `/${orgSlug}/staff`,
			icon: 'person',
			keywords: allowed([
				[msg`Team`, staffingNav.team],
				[msg`Time clock`, staffingNav.timeclock],
				[msg`Schedule`, staffingNav.schedule],
				[msg`Labor`, staffingNav.labor],
				[msg`Hiring`, staffingNav.hiring],
			]),
		},
		(canReadWebsite || canReadAnnouncements) && {
			label: msg`Website`,
			url: canReadWebsite
				? `/${orgSlug}/website`
				: `/${orgSlug}/website/announcements`,
			icon: 'monitor',
			keywords: allowed([
				[msg`Pages`, canReadWebsite],
				[msg`Forms`, canReadWebsite],
				[msg`Announcements`, canReadAnnouncements],
				[msg`Redirects`, canReadWebsite],
			]),
		},
	]
	return commands.filter((command) => command !== false)
}

const RECENTS_KEY = 'menuza:command-recents:'

// cmdk's default filter is fuzzy (the letters only have to appear in order),
// so "Test" matches sections like Website through their keywords. Require the
// typed text to appear as-is instead.
function matchesSearch(value: string, search: string, keywords?: string[]) {
	// The server already matched records, so they always pass. Going through the
	// filter (not forceMount) keeps cmdk's empty state and group visibility right.
	if (value.startsWith(RECORD_VALUE_PREFIX)) return 1
	const needle = search.trim().toLowerCase()
	if (!needle) return 1
	return [value, ...(keywords ?? [])].some((text) =>
		text.toLowerCase().includes(needle),
	)
		? 1
		: 0
}

interface CommandMenuProps {
	open: boolean
	onOpenChange: (open: boolean) => void
}

export function CommandMenu({ open, onOpenChange }: CommandMenuProps) {
	const [query, setQuery] = useState('')
	const [chip, setChip] = useState<ResultChip | null>(null)
	const [recents, setRecents] = useState<RecentEntry[]>([])
	const [hasTrackedUsage, setHasTrackedUsage] = useState(false)
	const rootData = useRouteLoaderData<typeof rootLoader>('root')
	const fetcher = useFetcher()
	const { _ } = useLingui()
	const navigate = useNavigate()
	const help = useOptionalHelp()
	const docsUrl = rootData?.docsUrl ?? null
	const whatsNewUrl = rootData?.whatsNewUrl ?? null
	const supportUnread = rootData?.supportUnread ?? 0

	const orgSlug =
		rootData?.userOrganizations?.currentOrganization?.organization.slug
	const organizationId =
		rootData?.userOrganizations?.currentOrganization?.organization.id
	const navigationCommands = orgSlug
		? getNavigationCommands({
				orgSlug,
				permissions:
					rootData?.userOrganizations?.currentOrganization?.organizationRole
						?.permissions ?? [],
				staffingNav: rootData?.staffingNav ?? HIDDEN_STAFFING_NAV,
				printShopNav: rootData?.printShopNav ?? HIDDEN_PRINT_SHOP_NAV,
				qrOrderingNav: rootData?.qrOrderingNav ?? HIDDEN_QR_ORDERING_NAV,
			})
		: []

	// Track command menu usage for onboarding (only once per session)
	useEffect(() => {
		if (open && !hasTrackedUsage && organizationId) {
			setHasTrackedUsage(true)
			void fetcher.submit(
				{ stepKey: 'explore_command_menu', organizationId },
				{ method: 'POST', action: '/api/onboarding/complete-step' },
			)
		}
	}, [open, hasTrackedUsage, organizationId, fetcher])

	// Orders, guests and menu records (#225), as you type. The active location
	// narrows the regional search; text is only ever sent where it may go.
	const activeLocationId = rootData?.activeLocationId ?? 'all'
	const search = useCommandSearch({
		open,
		query,
		orgSlug,
		locationId: activeLocationId,
	})
	const chips = resultChips(search)
	const searching = search.active
	const loading =
		search.menu.status === 'loading' ||
		search.orders.status === 'loading' ||
		search.guests.status === 'loading'
	// A chip whose group is gone (the text changed) no longer filters.
	const activeChip = chips.some((entry) => entry.id === chip) ? chip : null

	// Recent commands and records, kept in this browser only.
	const recentsKey = orgSlug ? `${RECENTS_KEY}${orgSlug}` : null
	useEffect(() => {
		if (!open || !recentsKey) return
		try {
			setRecents(parseRecents(window.localStorage.getItem(recentsKey)))
		} catch {
			setRecents([])
		}
	}, [open, recentsKey])
	const openEntry = useCallback(
		(entry: RecentEntry) => {
			if (recentsKey) {
				try {
					const next = pushRecent(
						parseRecents(window.localStorage.getItem(recentsKey)),
						entry,
					)
					window.localStorage.setItem(recentsKey, JSON.stringify(next))
				} catch {
					// Storage can be blocked; the menu works without it.
				}
			}
			void navigate(entry.href)
			onOpenChange(false)
		},
		[recentsKey, navigate, onOpenChange],
	)

	return (
		<CommandDialog
			open={open}
			onOpenChange={onOpenChange}
			className="rounded-lg border shadow-md md:min-w-[650px]"
		>
			<Command filter={matchesSearch}>
				<CommandInput
					placeholder={_(t`Search or jump to…`)}
					value={query}
					onValueChange={(value) => {
						setQuery(value)
						setChip(null)
					}}
				/>
				<ResultChips chips={chips} active={activeChip} onChange={setChip} />
				<CommandList className="md:min-h-[400px]">
					<CommandEmpty>
						{loading ? (
							<Trans>Searching…</Trans>
						) : (
							<Trans>No results found.</Trans>
						)}
					</CommandEmpty>

					{orgSlug ? (
						<SearchResultGroups
							search={search}
							query={query}
							orgSlug={orgSlug}
							chip={activeChip}
							onOpen={openEntry}
						/>
					) : null}

					{!searching && !query.trim() && recents.length > 0 ? (
						<CommandGroup heading={_(t`Recent`)} data-testid="recent-group">
							{recents.map((entry) => (
								<CommandItem
									key={`${entry.kind}-${entry.id}`}
									value={`${RECORD_VALUE_PREFIX}recent-${entry.kind}-${entry.id}`}
									onSelect={() => openEntry(entry)}
								>
									<Icon
										name={
											entry.kind === 'order'
												? 'receipt'
												: entry.kind === 'guest'
													? 'user'
													: 'history'
										}
									/>
									<span className="min-w-0 flex-1 truncate">{entry.label}</span>
								</CommandItem>
							))}
						</CommandGroup>
					) : null}

					{activeChip === null && navigationCommands.length > 0 && (
						<CommandGroup heading={_(t`Go to`)}>
							{navigationCommands.map((command) => (
								<CommandItem
									key={command.url}
									keywords={command.keywords?.map((keyword) => _(keyword))}
									onSelect={() =>
										openEntry({
											kind: 'command',
											id: command.url,
											label: _(command.label),
											href: command.url,
										})
									}
								>
									<Icon name={command.icon} />
									<span>{_(command.label)}</span>
								</CommandItem>
							))}
						</CommandGroup>
					)}

					{activeChip === null ? (
						<CommandGroup heading={_(t`Actions`)}>
							<CommandItem
								onSelect={() => {
									void navigate(`/${orgSlug}/notes/new`)
									onOpenChange(false)
								}}
							>
								<Icon name="plus" />
								<Trans>Create new note</Trans>
							</CommandItem>
							<CommandItem
								onSelect={() => {
									void navigate(`/${orgSlug}/settings/members`)
									onOpenChange(false)
								}}
							>
								<Icon name="user-plus" />
								<Trans>Invite new members</Trans>
							</CommandItem>
						</CommandGroup>
					) : null}

					{help && activeChip === null ? (
						<CommandGroup heading={_(t`Help`)}>
							<CommandItem
								keywords={[_(t`support`), _(t`contact`), _(t`question`)]}
								onSelect={() => {
									onOpenChange(false)
									help.open({ kind: 'support' })
								}}
							>
								<Icon name="message-circle" />
								<Trans>Contact support</Trans>
							</CommandItem>
							<CommandItem
								keywords={[_(t`bug`), _(t`broken`), _(t`error`), _(t`problem`)]}
								onSelect={() => {
									onOpenChange(false)
									help.open({ kind: 'problem' })
								}}
							>
								<Icon name="alert-triangle" />
								<Trans>Report a problem</Trans>
							</CommandItem>
							{orgSlug ? (
								<CommandItem
									keywords={[_(t`support`), _(t`replies`), _(t`tickets`)]}
									onSelect={() => {
										void navigate(`/${orgSlug}/support`)
										onOpenChange(false)
									}}
								>
									<Icon name="message-square" />
									<span>
										<Trans>My support requests</Trans>
										{supportUnread > 0 ? ` (${supportUnread})` : ''}
									</span>
								</CommandItem>
							) : null}
							{docsUrl ? (
								<CommandItem
									keywords={[_(t`docs`), _(t`guide`), _(t`articles`)]}
									onSelect={() => {
										window.open(docsUrl, '_blank', 'noopener,noreferrer')
										onOpenChange(false)
									}}
								>
									<Icon name="book-open" />
									<Trans>Help articles</Trans>
								</CommandItem>
							) : null}
							{whatsNewUrl ? (
								<CommandItem
									keywords={[_(t`changelog`), _(t`updates`), _(t`new`)]}
									onSelect={() => {
										window.open(whatsNewUrl, '_blank', 'noopener,noreferrer')
										onOpenChange(false)
									}}
								>
									<Icon name="sparkles" />
									<Trans>What's new</Trans>
								</CommandItem>
							) : null}
						</CommandGroup>
					) : null}

					{activeChip === null ? (
						<CommandGroup heading={_(t`Settings`)}>
							<CommandItem
								onSelect={() => {
									void navigate('/profile')
									onOpenChange(false)
								}}
							>
								<Icon name="user" />
								<span>
									<Trans>Account settings</Trans>
								</span>
								<CommandShortcut>P</CommandShortcut>
							</CommandItem>
							<CommandItem
								onSelect={() => {
									void navigate(`/${orgSlug}/settings/billing`)
									onOpenChange(false)
								}}
							>
								<Icon name="credit-card" />
								<span>
									<Trans>Billing</Trans>
								</span>
								<CommandShortcut>B</CommandShortcut>
							</CommandItem>
							<CommandItem
								onSelect={() => {
									void navigate(`/${orgSlug}/settings`)
									onOpenChange(false)
								}}
							>
								<Icon name="settings" />
								<span>
									<Trans>Settings</Trans>
								</span>
								<CommandShortcut>S</CommandShortcut>
							</CommandItem>
						</CommandGroup>
					) : null}
				</CommandList>
			</Command>
		</CommandDialog>
	)
}
