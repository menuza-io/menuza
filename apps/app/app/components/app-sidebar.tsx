import { Trans, msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { type OnboardingProgressData } from '@repo/common/onboarding'
import { useDirection } from '@repo/ui'
import { ArrowLeftIcon } from '@repo/ui/arrow-left-icon'
import { BuildingIcon } from '@repo/ui/building-icon'
import { Button } from '@repo/ui/button'
import { Card, CardContent, CardDescription, CardHeader } from '@repo/ui/card'
import { CircleHelpIcon } from '@repo/ui/circle-help'
import { HomeIcon } from '@repo/ui/home-icon'
import { Icon } from '@repo/ui/icon'
import { Kbd } from '@repo/ui/kbd'
import { LockOpenIcon } from '@repo/ui/lock-open-icon'
import { Logo } from '@repo/ui/logo'
import { MessageSquareMoreIcon } from '@repo/ui/message-square-more'
import { MonitorCogIcon } from '@repo/ui/monitor-cog-icon'
import { SettingsGearIcon } from '@repo/ui/settings-gear-icon'
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarHeader,
	SidebarMenuButton,
	useSidebar,
} from '@repo/ui/sidebar'
import { spring } from '@repo/ui/springs'
import { UserIcon } from '@repo/ui/user-icon'
import { UserRoundPlusIcon } from '@repo/ui/user-round-plus'
import { motion } from 'motion/react'
import React, { useEffect, useState } from 'react'
import { useLocation, useRouteLoaderData, Link } from 'react-router'
import { useCommandPalette } from '#app/components/command-palette-context.tsx'
import { LocationSwitcher } from '#app/components/location-switcher.tsx'
import { ModuleLocks } from '#app/components/modules/module-locks.tsx'
import { NavMain } from '#app/components/nav-main.tsx'
import { NavUser } from '#app/components/nav-user.tsx'
import { OnboardingChecklist } from '#app/components/onboarding-checklist.tsx'
import { TeamSwitcher } from '#app/components/team-switcher.tsx'
import { useChatUnreadCount } from '#app/hooks/use-chat-unread.ts'
import { useMailboxUnreadCount } from '#app/hooks/use-mailbox.ts'

import { type loader as rootLoader } from '#app/root.tsx'
import {
	HIDDEN_DISCOUNTS_NAV,
	type DiscountsNavAccess,
} from '#app/utils/discounts/nav.ts'
import {
	HIDDEN_GIFT_CARD_NAV,
	type GiftCardNavAccess,
} from '#app/utils/gift-cards/nav.ts'
import {
	HIDDEN_INVENTORY_NAV,
	type InventoryNavAccess,
} from '#app/utils/inventory/nav.ts'
import {
	HIDDEN_LOYALTY_NAV,
	type LoyaltyNavAccess,
} from '#app/utils/loyalty/nav.ts'
import {
	HIDDEN_PRINT_SHOP_NAV,
	type PrintShopNavAccess,
} from '#app/utils/print/nav.ts'
import {
	HIDDEN_QR_ORDERING_NAV,
	type QrOrderingNavAccess,
} from '#app/utils/qr/nav.ts'
import {
	HIDDEN_RESERVATIONS_NAV,
	type ReservationsNavAccess,
} from '#app/utils/reservations/nav.ts'
import {
	HIDDEN_STAFFING_NAV,
	type StaffingNavAccess,
} from '#app/utils/staffing/nav.ts'
import { ChatSidebarLink } from './chat/chat-sidebar-link.tsx'
import FeedbackModal from './core/feedback-modal'
import FavoriteNotes from './favorite-notes'
import { FeatureUpdates } from './feature-updates'
import { CalendarIcon } from './icons/calendar-icon'
import { ChartPieIcon } from './icons/chart-pie-icon'
import { DiscountIcon } from './icons/discount-icon'
import { ExternalLinkIcon } from './icons/external-link-icon'
import { GalleryHorizontalEndIcon } from './icons/gallery-horizontal-end-icon'
import { MailboxIcon } from './icons/mailbox-icon'
import { NoteIcon } from './icons/note-icon'
import { PackageIcon } from './icons/package-icon'
import { PhoneIcon } from './icons/phone-icon'
import { ReceiptIcon } from './icons/receipt-icon'
import { SendIcon } from './icons/send-icon'
import { StarIcon } from './icons/star-icon'
import { UserRoundGroupIcon } from './icons/user-round-group-icon'
import { UsersRoundIcon } from './icons/users-round-icon'
import { UtensilsIcon } from './icons/utensils-icon'
import { NavSecondary } from './nav-secondary'

// Upgrade Account Card Component
function UpgradeAccountCard({
	trialStatus,
	orgSlug,
	launchStatus,
}: {
	trialStatus: { isActive: boolean; daysRemaining: number }
	orgSlug: string
	launchStatus?: string
}) {
	if (trialStatus.isActive) return null
	if (trialStatus.daysRemaining < 0) return null
	// Hide upgrade card for PUBLIC_BETA and CLOSED_BETA
	if (launchStatus === 'PUBLIC_BETA' || launchStatus === 'CLOSED_BETA')
		return null

	// Extract for lingui compliance
	const daysRemaining = trialStatus.daysRemaining

	return (
		<Card className="bg-sidebar-accent dark:bg-sidebar-accent border-sidebar-border mx-2 mb-4 gap-1 border p-2 group-data-[collapsible=icon]:hidden">
			<CardHeader className="p-2">
				<CardDescription className="text-sidebar-foreground">
					<Trans>
						There are{' '}
						<span className="text-destructive font-bold dark:text-red-400">
							{daysRemaining} days
						</span>{' '}
						left in your trial. Get in touch with questions or feedback.
					</Trans>
				</CardDescription>
			</CardHeader>
			<CardContent className="-mt-4 flex flex-col gap-1 border-0 bg-transparent p-2 pb-0 shadow-none ring-0">
				<Button
					variant="secondary"
					size="sm"
					className="bg-sidebar-foreground text-sidebar hover:bg-sidebar-foreground/70 w-full"
					render={<Link to={`/${orgSlug}/settings/billing`} />}
				>
					<Trans>Upgrade</Trans>
				</Button>
				<Button
					variant="link"
					size="sm"
					className="text-sidebar-foreground hover:text-sidebar-foreground/80 w-full"
				>
					<Trans>Get in touch</Trans>
				</Button>
			</CardContent>
		</Card>
	)
}

// Account Sidebar Component
function AccountSidebar({
	user,
	location,
	orgSlug,
	docsUrl,
	onFeedbackClick,
}: {
	user: any
	location: any
	orgSlug: string | undefined
	docsUrl?: string | null
	onFeedbackClick: () => void
}) {
	const { _ } = useLingui()
	const isProfileRoute = location.pathname === '/profile'
	const isSecurityRoute = location.pathname === '/security'
	const isOrganizationsRoute = location.pathname === '/organizations'

	const navMain = [
		{
			title: _(msg`Dashboard`),
			url: orgSlug ? `/${orgSlug}` : '/organizations',
			isActive: false,
			icon: ArrowLeftIcon,
		},
		{
			title: _(msg`Profile`),
			url: '/profile',
			isActive: isProfileRoute,
			icon: UserIcon,
		},
		{
			title: _(msg`Security`),
			url: '/security',
			isActive: isSecurityRoute,
			icon: LockOpenIcon,
		},
		{
			title: _(msg`Restaurants`),
			url: '/organizations',
			isActive: isOrganizationsRoute,
			icon: BuildingIcon,
		},
	]

	const navSecondary = [
		...(docsUrl
			? [
					{
						title: _(msg`Get help`),
						url: docsUrl,
						icon: CircleHelpIcon,
						target: '_blank',
					},
				]
			: []),
		{
			title: _(msg`Give feedback`),
			icon: MessageSquareMoreIcon,
			onClick: onFeedbackClick,
		},
	]

	return (
		<>
			<SidebarContent>
				<NavMain items={navMain} />
				<div className="mt-auto">
					<NavSecondary items={navSecondary} />
				</div>
			</SidebarContent>
			<SidebarFooter>
				<NavUser user={user} />
			</SidebarFooter>
		</>
	)
}

// Organization Sidebar Component
function OrganizationSidebar({
	user,
	location,
	onboardingProgress,
	orgSlug,
	organizationId,
	homePageId,
	favoriteNotes,
	setHasVisibleFeatureUpdates,
	trialStatus,
	rootData,
	onFeedbackClick,
	extensionId,
	docsUrl,
	commandOpen,
	setCommandOpen,
}: {
	user: any
	location: any
	onboardingProgress: OnboardingProgressData | null | undefined
	orgSlug: string | undefined
	organizationId: string | undefined
	homePageId: string | null
	favoriteNotes: any
	setHasVisibleFeatureUpdates: (value: boolean) => void
	trialStatus?: { isActive: boolean; daysRemaining: number }
	rootData: any
	onFeedbackClick: () => void
	extensionId?: string
	docsUrl?: string | null
	commandOpen: boolean
	setCommandOpen: (open: boolean) => void
}) {
	const { _ } = useLingui()
	const goToHomepageLabel = _(msg`Go to homepage`)
	const searchNotesLabel = _(msg`Search`)
	const [isExtensionInstalled, setIsExtensionInstalled] = useState(false)
	const canManageRoles =
		rootData?.userOrganizations?.currentOrganization?.organizationRole.id ===
		'org_role_admin'
	const orgPermissions =
		rootData?.userOrganizations?.currentOrganization?.organizationRole
			?.permissions ?? []
	const hasOrgPermission = (action: string, entity: string) =>
		orgPermissions.some(
			(permission: { action: string; entity: string }) =>
				permission.action === action && permission.entity === entity,
		)
	const canReadWebsite = hasOrgPermission('read', 'website')
	const mailboxUnreadCount = useMailboxUnreadCount(orgSlug, canReadWebsite)
	const mailboxUnreadLabelCount = mailboxUnreadCount ?? 0
	const canManageChat = hasOrgPermission('update', 'chat')
	const chatUnreadCount = useChatUnreadCount(orgSlug, true)
	const canReadAnnouncements = hasOrgPermission('read', 'announcement')
	const canReadCampaigns = hasOrgPermission('read', 'campaign')
	const canReadAutomations = hasOrgPermission('read', 'automation')
	const canReadMenu = hasOrgPermission('read', 'menu')
	const canReadPhoneAgent = hasOrgPermission('read', 'phone_agent')
	const canReadPhoneCalls = hasOrgPermission('read', 'phone_call')
	const canReadSettings = hasOrgPermission('read', 'settings')
	// Computed on the server from the org's staffing flags plus the member's
	// permissions; the Staff group does not exist until both allow it.
	const staffingNav: StaffingNavAccess =
		rootData?.staffingNav ?? HIDDEN_STAFFING_NAV
	const reservationsNav: ReservationsNavAccess =
		rootData?.reservationsNav ?? HIDDEN_RESERVATIONS_NAV
	const loyaltyNav: LoyaltyNavAccess =
		rootData?.loyaltyNav ?? HIDDEN_LOYALTY_NAV
	const discountsNav: DiscountsNavAccess =
		rootData?.discountsNav ?? HIDDEN_DISCOUNTS_NAV
	const giftCardsNav: GiftCardNavAccess =
		rootData?.giftCardsNav ?? HIDDEN_GIFT_CARD_NAV
	const inventoryNav: InventoryNavAccess =
		rootData?.inventoryNav ?? HIDDEN_INVENTORY_NAV
	const printShopNav: PrintShopNavAccess =
		rootData?.printShopNav ?? HIDDEN_PRINT_SHOP_NAV
	const qrOrderingNav: QrOrderingNavAccess =
		rootData?.qrOrderingNav ?? HIDDEN_QR_ORDERING_NAV
	const showAudiencesNav = rootData?.marketingNav?.audiences === true
	const showCustomerAppNav = rootData?.marketingNav?.customerApp === true
	const showLinksNav = rootData?.marketingNav?.links === true
	const showCalendarNav = rootData?.marketingNav?.calendar === true

	useEffect(() => {
		if (!extensionId) return

		// Type assertion for Chrome extension API
		const chromeWindow = window as any
		if (chromeWindow?.chrome?.runtime?.sendMessage) {
			try {
				chromeWindow.chrome.runtime.sendMessage(
					extensionId,
					{ type: 'PING' },
					() => {
						if (chromeWindow.chrome?.runtime?.lastError) {
							setIsExtensionInstalled(false)
						} else {
							setIsExtensionInstalled(true)
						}
					},
				)
			} catch {
				setIsExtensionInstalled(false)
			}
		}
	}, [extensionId])
	const navMain = [
		{
			title: _(msg`Dashboard`),
			url: `/${orgSlug}`,
			isActive:
				location.pathname === `/${orgSlug}` ||
				location.pathname.startsWith(`/${orgSlug}/dashboards/`),
			icon: HomeIcon,
		},
		{
			title: _(msg`Reports`),
			url: `/${orgSlug}/reports`,
			// Reservation reports are the "Reservations" group on this page.
			isActive: location.pathname.includes(`/${orgSlug}/reports`),
			icon: ChartPieIcon,
		},
		{
			title: _(msg`Notes`),
			url: `/${orgSlug}/notes`,
			isActive: location.pathname.includes(`/${orgSlug}/notes`),
			icon: NoteIcon,
		},
		{
			title: _(msg`Media library`),
			url: `/${orgSlug}/media`,
			isActive: location.pathname.includes(`/${orgSlug}/media`),
			icon: GalleryHorizontalEndIcon,
		},
		{
			title: _(msg`Customers`),
			url: `/${orgSlug}/customers`,
			isActive: location.pathname.includes(`/${orgSlug}/customers`),
			icon: UsersRoundIcon,
		},
		{
			title: _(msg`Menu`),
			url: `/${orgSlug}/menu`,
			isActive: location.pathname.includes(`/${orgSlug}/menu`),
			icon: UtensilsIcon,
			items: [
				{
					title: _(msg`Overview`),
					url: `/${orgSlug}/menu`,
					isActive:
						location.pathname === `/${orgSlug}/menu` ||
						location.pathname === `/${orgSlug}/menu/`,
				},
				{
					title: _(msg`Menus`),
					url: `/${orgSlug}/menu/menus`,
					isActive: location.pathname.includes(`/${orgSlug}/menu/menus`),
				},
				{
					title: _(msg`Categories`),
					url: `/${orgSlug}/menu/categories`,
					isActive: location.pathname.includes(`/${orgSlug}/menu/categories`),
				},
				{
					title: _(msg`Items`),
					url: `/${orgSlug}/menu/items`,
					isActive: location.pathname.includes(`/${orgSlug}/menu/items`),
				},
				{
					title: _(msg`Modifier Groups`),
					url: `/${orgSlug}/menu/modifiers`,
					isActive: location.pathname.includes(`/${orgSlug}/menu/modifiers`),
				},
				{
					title: _(msg`Options`),
					url: `/${orgSlug}/menu/options`,
					isActive: location.pathname.includes(`/${orgSlug}/menu/options`),
				},
				{
					title: _(msg`Drops`),
					url: `/${orgSlug}/menu/drops`,
					isActive: location.pathname.includes(`/${orgSlug}/menu/drops`),
				},
			],
		},
		{
			title: _(msg`Orders`),
			url: `/${orgSlug}/orders`,
			isActive: location.pathname.startsWith(`/${orgSlug}/orders`),
			icon: ReceiptIcon,
		},
		{
			title: _(msg`Discounts`),
			url: `/${orgSlug}/discounts`,
			isActive: location.pathname.startsWith(`/${orgSlug}/discounts`),
			icon: DiscountIcon,
		},
		{
			title: _(msg`Gift cards`),
			url: `/${orgSlug}/gift-cards`,
			isActive: location.pathname.startsWith(`/${orgSlug}/gift-cards`),
			icon: ReceiptIcon,
		},
		{
			title: _(msg`Inventory`),
			url: `/${orgSlug}/inventory`,
			isActive: location.pathname.startsWith(`/${orgSlug}/inventory`),
			icon: PackageIcon,
			items: [
				{
					title: _(msg`Today`),
					url: `/${orgSlug}/inventory/today`,
					isActive: location.pathname.startsWith(`/${orgSlug}/inventory/today`),
				},
				{
					title: _(msg`Stock`),
					url: `/${orgSlug}/inventory/stock`,
					isActive: location.pathname.startsWith(`/${orgSlug}/inventory/stock`),
				},
				{
					title: _(msg`Counts`),
					url: `/${orgSlug}/inventory/counts`,
					isActive: location.pathname.startsWith(
						`/${orgSlug}/inventory/counts`,
					),
				},
				{
					title: _(msg`Purchasing`),
					url: `/${orgSlug}/inventory/purchasing`,
					isActive: location.pathname.startsWith(
						`/${orgSlug}/inventory/purchasing`,
					),
				},
				{
					title: _(msg`Prep`),
					url: `/${orgSlug}/inventory/prep`,
					isActive: location.pathname.startsWith(`/${orgSlug}/inventory/prep`),
				},
				{
					title: _(msg`Waste`),
					url: `/${orgSlug}/inventory/waste`,
					isActive: location.pathname.startsWith(`/${orgSlug}/inventory/waste`),
				},
			],
		},
		{
			title: _(msg`Mailbox`),
			url: `/${orgSlug}/mailbox`,
			isActive: location.pathname === `/${orgSlug}/mailbox`,
			icon: MailboxIcon,
			badge:
				mailboxUnreadCount && mailboxUnreadCount > 0
					? mailboxUnreadCount
					: undefined,
			badgeLabel: _(msg`${mailboxUnreadLabelCount} unread`),
		},
		{
			title: _(msg`Marketing`),
			url: `/${orgSlug}/marketing`,
			isActive: location.pathname.includes(`/${orgSlug}/marketing`),
			icon: SendIcon,
			items: [
				{
					title: _(msg`Overview`),
					url: `/${orgSlug}/marketing`,
					isActive:
						location.pathname === `/${orgSlug}/marketing` ||
						location.pathname === `/${orgSlug}/marketing/`,
				},
				{
					title: _(msg`Broadcasts`),
					url: `/${orgSlug}/marketing/campaigns`,
					isActive: location.pathname.includes(
						`/${orgSlug}/marketing/campaigns`,
					),
				},
				{
					title: _(msg`Automations`),
					url: `/${orgSlug}/marketing/automations`,
					isActive: location.pathname.includes(
						`/${orgSlug}/marketing/automations`,
					),
				},
				{
					title: _(msg`Audiences`),
					url: `/${orgSlug}/marketing/audiences`,
					isActive: location.pathname.includes(
						`/${orgSlug}/marketing/audiences`,
					),
				},
				{
					title: _(msg`Templates`),
					url: `/${orgSlug}/marketing/templates`,
					isActive: location.pathname.includes(
						`/${orgSlug}/marketing/templates`,
					),
				},
				{
					title: _(msg`Calendar`),
					url: `/${orgSlug}/marketing/calendar`,
					isActive: location.pathname.includes(
						`/${orgSlug}/marketing/calendar`,
					),
				},
				{
					title: _(msg`Social media`),
					url: `/${orgSlug}/marketing/social`,
					isActive: location.pathname.includes(`/${orgSlug}/marketing/social`),
				},
				{
					title: _(msg`Links`),
					url: `/${orgSlug}/marketing/links`,
					isActive: location.pathname.includes(`/${orgSlug}/marketing/links`),
				},
				{
					title: _(msg`Print shop`),
					url: `/${orgSlug}/marketing/print`,
					isActive: location.pathname.includes(`/${orgSlug}/marketing/print`),
				},
				{
					title: _(msg`Customer app`),
					url: `/${orgSlug}/marketing/customer-app`,
					isActive: location.pathname.includes(
						`/${orgSlug}/marketing/customer-app`,
					),
				},
			],
		},
		{
			title: _(msg`Phone agent`),
			url: `/${orgSlug}/phone-agent`,
			isActive: location.pathname.includes(`/${orgSlug}/phone-agent`),
			icon: PhoneIcon,
			items: [
				{
					title: _(msg`Calls`),
					url: `/${orgSlug}/phone-agent/calls`,
					isActive: location.pathname.includes(`/${orgSlug}/phone-agent/calls`),
				},
				{
					title: _(msg`Settings`),
					url: `/${orgSlug}/phone-agent`,
					isActive:
						location.pathname.includes(`/${orgSlug}/phone-agent`) &&
						!location.pathname.includes(`/${orgSlug}/phone-agent/calls`),
				},
			],
		},
		{
			title: _(msg`Reservations`),
			url: `/${orgSlug}/reservations`,
			isActive: location.pathname.includes(`/${orgSlug}/reservations`),
			icon: CalendarIcon,
			items: [
				{
					// Every day view (Board, Timeline, Floor, List, Overview) is
					// reached from Today; it is one entry, not five.
					title: _(msg`Today`),
					url: `/${orgSlug}/reservations/today`,
					isActive: ['today', 'book', 'timeline', 'floor', 'overview'].some(
						(view) =>
							location.pathname.includes(`/${orgSlug}/reservations/${view}`),
					),
				},
				{
					title: _(msg`Calendar`),
					url: `/${orgSlug}/reservations/calendar`,
					isActive: location.pathname.includes(
						`/${orgSlug}/reservations/calendar`,
					),
				},
				{
					title: _(msg`Waitlist`),
					url: `/${orgSlug}/reservations/waitlist`,
					isActive: location.pathname.includes(
						`/${orgSlug}/reservations/waitlist`,
					),
				},
				{
					title: _(msg`Experiences`),
					url: `/${orgSlug}/reservations/experiences`,
					isActive: location.pathname.includes(
						`/${orgSlug}/reservations/experiences`,
					),
				},
				{
					title: _(msg`Settings`),
					url: `/${orgSlug}/reservations/settings`,
					isActive: location.pathname.includes(
						`/${orgSlug}/reservations/settings`,
					),
				},
			],
		},
		{
			title: _(msg`Loyalty`),
			url: `/${orgSlug}/loyalty`,
			isActive: location.pathname.includes(`/${orgSlug}/loyalty`),
			icon: StarIcon,
			items: [
				{
					title: _(msg`Overview`),
					url: `/${orgSlug}/loyalty/overview`,
					isActive: location.pathname.includes(`/${orgSlug}/loyalty/overview`),
				},
				{
					title: _(msg`Program`),
					url: `/${orgSlug}/loyalty/program`,
					isActive: location.pathname.includes(`/${orgSlug}/loyalty/program`),
				},
				{
					title: _(msg`Rewards`),
					url: `/${orgSlug}/loyalty/rewards`,
					isActive: location.pathname.includes(`/${orgSlug}/loyalty/rewards`),
				},
				{
					title: _(msg`Activity`),
					url: `/${orgSlug}/loyalty/activity`,
					isActive: location.pathname.includes(`/${orgSlug}/loyalty/activity`),
				},
			],
		},
		{
			title: _(msg`Staff`),
			url: `/${orgSlug}/staff`,
			isActive: location.pathname.includes(`/${orgSlug}/staff`),
			icon: UserRoundGroupIcon,
			items: [
				{
					title: _(msg`Team`),
					url: `/${orgSlug}/staff/team`,
					isActive: location.pathname.includes(`/${orgSlug}/staff/team`),
				},
				{
					title: _(msg`Time clock`),
					url: `/${orgSlug}/staff/timeclock`,
					isActive: location.pathname.includes(`/${orgSlug}/staff/timeclock`),
				},
				{
					title: _(msg`Schedule`),
					url: `/${orgSlug}/staff/schedule`,
					isActive: location.pathname.includes(`/${orgSlug}/staff/schedule`),
				},
				{
					title: _(msg`Labor`),
					url: `/${orgSlug}/staff/labor`,
					isActive: location.pathname.includes(`/${orgSlug}/staff/labor`),
				},
				{
					title: _(msg`Hiring`),
					url: `/${orgSlug}/staff/hiring`,
					isActive: location.pathname.includes(`/${orgSlug}/staff/hiring`),
				},
			],
		},
		{
			title: _(msg`Website`),
			url: `/${orgSlug}/website`,
			isActive: location.pathname.includes(`/${orgSlug}/website`),
			icon: MonitorCogIcon,
			items: [
				{
					title: _(msg`General Settings`),
					url: `/${orgSlug}/website`,
					isActive: location.pathname === `/${orgSlug}/website`,
				},
				{
					title: _(msg`Pages`),
					url: `/${orgSlug}/website/pages`,
					isActive: location.pathname.includes(`/${orgSlug}/website/pages`),
				},
				{
					title: _(msg`Forms`),
					url: `/${orgSlug}/website/forms`,
					isActive: location.pathname.includes(`/${orgSlug}/website/forms`),
				},
				{
					title: _(msg`Analytics`),
					url: `/${orgSlug}/website/analytics`,
					isActive: location.pathname.includes(`/${orgSlug}/website/analytics`),
				},
				...(homePageId
					? [
							{
								title: _(msg`Branding`),
								url: `/${orgSlug}/website/pages/${homePageId}?panel=branding`,
								isActive:
									location.pathname.includes(`/${orgSlug}/website/pages/`) &&
									location.search.includes('panel=branding'),
							},
						]
					: []),
				{
					title: _(msg`Announcements`),
					url: `/${orgSlug}/website/announcements`,
					isActive: location.pathname.includes(
						`/${orgSlug}/website/announcements`,
					),
				},
				{
					title: _(msg`Redirects`),
					url: `/${orgSlug}/website/redirects`,
					isActive: location.pathname.includes(`/${orgSlug}/website/redirects`),
				},
			],
		},
		{
			title: _(msg`Settings`),
			url: `/${orgSlug}/settings`,
			isActive:
				location.pathname.includes(`/${orgSlug}/settings`) ||
				location.pathname.includes(`/${orgSlug}/mcp`),
			icon: SettingsGearIcon,
			items: [
				{
					title: _(msg`General`),
					url: `/${orgSlug}/settings`,
					isActive: location.pathname === `/${orgSlug}/settings`,
				},
				{
					title: _(msg`Locations`),
					url: `/${orgSlug}/settings/locations`,
					isActive: location.pathname.includes(
						`/${orgSlug}/settings/locations`,
					),
				},
				{
					title: _(msg`Members`),
					url: `/${orgSlug}/settings/members`,
					isActive: location.pathname === `/${orgSlug}/settings/members`,
				},
				...(canManageRoles
					? [
							{
								title: _(msg`Roles & access`),
								url: `/${orgSlug}/settings/roles`,
								isActive: location.pathname === `/${orgSlug}/settings/roles`,
							},
						]
					: []),
				...(canManageChat
					? [
							{
								title: _(msg`Chat channels`),
								url: `/${orgSlug}/settings/chat`,
								isActive: location.pathname === `/${orgSlug}/settings/chat`,
							},
						]
					: []),
				{
					title: _(msg`Apps`),
					url: `/${orgSlug}/settings/apps`,
					isActive: location.pathname === `/${orgSlug}/settings/apps`,
				},
				{
					title: _(msg`Labs`),
					url: `/${orgSlug}/settings/labs`,
					isActive: location.pathname === `/${orgSlug}/settings/labs`,
				},
				{
					title: _(msg`Integrations`),
					url: `/${orgSlug}/settings/integrations`,
					isActive: location.pathname === `/${orgSlug}/settings/integrations`,
				},
				{
					title: _(msg`Shop`),
					url: `/${orgSlug}/settings/shop`,
					isActive: location.pathname === `/${orgSlug}/settings/shop`,
				},
				{
					title: _(msg`Payments`),
					url: `/${orgSlug}/payments`,
					isActive:
						location.pathname === `/${orgSlug}/payments` ||
						location.pathname.startsWith(`/${orgSlug}/payments/`),
				},
				...(canReadMenu
					? [
							{
								title: _(msg`Terminals`),
								url: `/${orgSlug}/settings/terminals`,
								isActive:
									location.pathname === `/${orgSlug}/settings/terminals`,
							},
						]
					: []),
				...(qrOrderingNav.visible
					? [
							{
								title: _(msg`QR tables`),
								url: `/${orgSlug}/settings/qr-tables`,
								isActive:
									location.pathname.startsWith(`/${orgSlug}/settings/qr-`) ||
									location.pathname.startsWith(`/${orgSlug}/qr/`),
							},
						]
					: []),
				{
					title: _(msg`MCP Server`),
					url: `/${orgSlug}/mcp`,
					isActive: location.pathname.includes(`/${orgSlug}/mcp`),
				},
				{
					title: _(msg`Notifications`),
					url: `/${orgSlug}/settings/notifications`,
					isActive: location.pathname === `/${orgSlug}/settings/notifications`,
				},
				{
					title: _(msg`Legal`),
					url: `/${orgSlug}/settings/legal`,
					isActive: location.pathname === `/${orgSlug}/settings/legal`,
				},
				// Hide billing for PUBLIC_BETA and CLOSED_BETA
				...(rootData?.launchStatus !== 'PUBLIC_BETA' &&
				rootData?.launchStatus !== 'CLOSED_BETA'
					? [
							{
								title: _(msg`Billing`),
								url: `/${orgSlug}/settings/billing`,
								isActive: location.pathname === `/${orgSlug}/settings/billing`,
							},
						]
					: []),
			],
		},
	]

	// Only show sections the current role can read; every route is still
	// enforced server-side.
	const visibleNavMain = navMain
		.filter((item) => {
			if (item.url === `/${orgSlug}/mailbox`) {
				return canReadWebsite || canReadPhoneCalls
			}
			if (item.url === `/${orgSlug}/marketing`) {
				return canReadCampaigns || canReadAutomations || printShopNav.visible
			}
			if (item.url === `/${orgSlug}/website`) {
				return canReadWebsite || canReadAnnouncements
			}
			if (
				item.url === `/${orgSlug}/menu` ||
				item.url === `/${orgSlug}/orders`
			) {
				return canReadMenu
			}
			if (item.url === `/${orgSlug}/phone-agent`) {
				return canReadPhoneAgent || canReadPhoneCalls
			}
			if (item.url === `/${orgSlug}/discounts`) {
				return discountsNav.visible
			}
			if (item.url === `/${orgSlug}/gift-cards`) {
				return giftCardsNav.visible
			}
			if (item.url === `/${orgSlug}/reservations`) {
				return reservationsNav.visible
			}
			if (item.url === `/${orgSlug}/loyalty`) {
				return loyaltyNav.visible
			}
			if (item.url === `/${orgSlug}/inventory`) {
				return inventoryNav.visible
			}
			// Customers is the one people screen: contact data (settings read) or
			// the reservation guest grant opens it.
			if (item.url === `/${orgSlug}/customers`) {
				return canReadSettings || reservationsNav.customers
			}
			if (item.url === `/${orgSlug}/staff`) {
				return staffingNav.visible
			}
			return true
		})
		.map((item) => {
			if (!('items' in item) || !item.items) return item
			if (item.url === `/${orgSlug}/marketing`) {
				return {
					...item,
					items: item.items.filter((subItem) => {
						if (subItem.url.includes('/marketing/campaigns')) {
							return canReadCampaigns
						}
						if (subItem.url.includes('/marketing/automations')) {
							return canReadAutomations
						}
						if (subItem.url.includes('/marketing/audiences')) {
							return showAudiencesNav && canReadCampaigns
						}
						if (subItem.url.includes('/marketing/templates')) {
							return canReadCampaigns || canReadAutomations
						}
						if (subItem.url.includes('/marketing/calendar')) {
							return showCalendarNav && canReadCampaigns
						}
						if (subItem.url.includes('/marketing/links')) {
							return showLinksNav && canReadCampaigns
						}
						if (subItem.url.includes('/marketing/social')) {
							return canReadCampaigns
						}
						if (subItem.url.includes('/marketing/print')) {
							return printShopNav.visible
						}
						if (subItem.url.includes('/marketing/customer-app')) {
							return showCustomerAppNav
						}
						return true
					}),
				}
			}
			if (item.url === `/${orgSlug}/phone-agent`) {
				const callsUrl = `/${orgSlug}/phone-agent/calls`
				return {
					...item,
					// People who can only see calls land on Calls, not settings.
					url: canReadPhoneAgent ? item.url : callsUrl,
					items: item.items.filter((subItem) =>
						subItem.url === callsUrl ? canReadPhoneCalls : canReadPhoneAgent,
					),
				}
			}
			if (item.url === `/${orgSlug}/reservations`) {
				const allowedByUrl: Record<string, boolean> = {
					[`/${orgSlug}/reservations/today`]: reservationsNav.today,
					[`/${orgSlug}/reservations/calendar`]: reservationsNav.book,
					[`/${orgSlug}/reservations/waitlist`]: reservationsNav.waitlist,
					[`/${orgSlug}/reservations/experiences`]: reservationsNav.experiences,
					[`/${orgSlug}/reservations/settings`]: reservationsNav.settings,
				}
				const visibleItems = item.items.filter(
					(subItem) => allowedByUrl[subItem.url] === true,
				)
				return {
					...item,
					url: visibleItems[0]?.url ?? item.url,
					items: visibleItems,
				}
			}
			if (item.url === `/${orgSlug}/loyalty`) {
				const allowedByUrl: Record<string, boolean> = {
					[`/${orgSlug}/loyalty/overview`]: loyaltyNav.overview,
					[`/${orgSlug}/loyalty/program`]: loyaltyNav.program,
					[`/${orgSlug}/loyalty/rewards`]: loyaltyNav.rewards,
					[`/${orgSlug}/loyalty/activity`]: loyaltyNav.activity,
				}
				const visibleItems = item.items.filter(
					(subItem) => allowedByUrl[subItem.url] === true,
				)
				return {
					...item,
					url: visibleItems[0]?.url ?? item.url,
					items: visibleItems,
				}
			}
			if (item.url === `/${orgSlug}/inventory`) {
				const allowedByUrl: Record<string, boolean> = {
					[`/${orgSlug}/inventory/today`]: inventoryNav.today,
					[`/${orgSlug}/inventory/stock`]: inventoryNav.stock,
					[`/${orgSlug}/inventory/counts`]: inventoryNav.counts,
					[`/${orgSlug}/inventory/purchasing`]: inventoryNav.purchasing,
					[`/${orgSlug}/inventory/prep`]: inventoryNav.prep,
					// Waste steps aside for Prep and lives on Today then.
					[`/${orgSlug}/inventory/waste`]:
						inventoryNav.waste && !inventoryNav.prep,
				}
				const visibleItems = item.items.filter(
					(subItem) => allowedByUrl[subItem.url] === true,
				)
				return {
					...item,
					url: visibleItems[0]?.url ?? item.url,
					items: visibleItems,
				}
			}
			if (item.url === `/${orgSlug}/staff`) {
				const allowedByUrl: Record<string, boolean> = {
					[`/${orgSlug}/staff/team`]: staffingNav.team,
					[`/${orgSlug}/staff/timeclock`]: staffingNav.timeclock,
					[`/${orgSlug}/staff/schedule`]: staffingNav.schedule,
					[`/${orgSlug}/staff/labor`]: staffingNav.labor,
					[`/${orgSlug}/staff/hiring`]: staffingNav.hiring,
				}
				const visibleItems = item.items.filter(
					(subItem) => allowedByUrl[subItem.url] === true,
				)
				return {
					...item,
					// Land on the first section the member can actually open.
					url: visibleItems[0]?.url ?? item.url,
					items: visibleItems,
				}
			}
			if (item.url === `/${orgSlug}/website`) {
				return {
					...item,
					items: item.items.filter((subItem) => {
						if (subItem.url.includes('/website/announcements')) {
							return canReadAnnouncements
						}
						return canReadWebsite
					}),
				}
			}
			return item
		})

	const navSecondary = [
		...(!isExtensionInstalled &&
		extensionId &&
		extensionId !== 'your-extension-id'
			? [
					{
						title: _(msg`Get chrome extension`),
						url: `https://chrome.google.com/webstore/detail/${extensionId}`,
						icon: ExternalLinkIcon,
						target: '_blank',
					},
				]
			: []),
		{
			title: _(msg`Add members`),
			url: `/${orgSlug}/settings/members`,
			icon: UserRoundPlusIcon,
		},
		...(docsUrl
			? [
					{
						title: _(msg`Get help`),
						url: docsUrl,
						icon: CircleHelpIcon,
						target: '_blank',
					},
				]
			: []),
		{
			title: _(msg`Give feedback`),
			icon: MessageSquareMoreIcon,
			onClick: onFeedbackClick,
		},
	]

	return (
		<>
			<SidebarHeader className="gap-1.5 px-2 pt-2 pb-1">
				<div
					className="flex w-full min-w-0 items-center gap-1 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:items-stretch group-data-[collapsible=icon]:gap-1"
					role="group"
					aria-label={_(msg`App header`)}
				>
					{orgSlug ? (
						<>
							<div className="min-w-0 flex-1">
								<TeamSwitcher />
							</div>
							<div className="flex shrink-0 items-center group-data-[collapsible=icon]:w-full group-data-[collapsible=icon]:justify-center">
								<ChatSidebarLink
									orgSlug={orgSlug}
									unreadCount={chatUnreadCount}
									isActive={location.pathname === `/${orgSlug}/chat`}
								/>
							</div>
						</>
					) : (
						<Link
							to="/"
							aria-label={goToHomepageLabel}
							className="flex min-w-0 flex-1 justify-start overflow-hidden group-data-[collapsible=icon]:w-full group-data-[collapsible=icon]:flex-none group-data-[collapsible=icon]:justify-center"
						>
							<Logo
								className="h-8 max-w-full px-1.5 transition-[gap] duration-180 ease-out group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:px-0 motion-reduce:transition-none"
								aria-hidden="true"
							/>
						</Link>
					)}
				</div>
				{orgSlug ? <LocationSwitcher /> : null}
				<SidebarMenuButton
					variant="outline"
					tooltip={searchNotesLabel}
					className="text-muted-foreground bg-card border-border-strong rounded-md border text-left font-normal shadow-xs group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent md:hidden"
					onClick={() => setCommandOpen(true)}
					aria-haspopup="dialog"
					aria-expanded={commandOpen}
					aria-label={searchNotesLabel}
				>
					<Icon name="search" className="h-4 w-4 shrink-0" />
					<span className="min-w-0 flex-1 truncate group-data-[collapsible=icon]:hidden">
						<Trans>Search…</Trans>
					</span>
					<Kbd className="shrink-0 group-data-[collapsible=icon]:hidden">F</Kbd>
				</SidebarMenuButton>
			</SidebarHeader>

			<SidebarContent>
				{/* Onboarding Checklist */}
				{onboardingProgress &&
					!onboardingProgress.isCompleted &&
					onboardingProgress.isVisible &&
					orgSlug &&
					organizationId && (
						<OnboardingChecklist
							progress={onboardingProgress}
							orgSlug={orgSlug}
							organizationId={organizationId}
							variant="sidebar"
						/>
					)}

				<NavMain items={visibleNavMain} />

				{/* Modules the next plan up includes (#127), loaded after the page. */}
				{orgSlug ? <ModuleLocks orgSlug={orgSlug} /> : null}

				{/* Favorite Notes */}
				{favoriteNotes && orgSlug && (
					<FavoriteNotes favoriteNotes={favoriteNotes} orgSlug={orgSlug} />
				)}

				<div className="mt-auto">
					{/* Upgrade Account Card */}
					{trialStatus && orgSlug && (
						<UpgradeAccountCard
							trialStatus={trialStatus}
							orgSlug={orgSlug}
							launchStatus={rootData?.launchStatus}
						/>
					)}
					{/* Feature Updates */}
					{!trialStatus && (
						<FeatureUpdates onVisibilityChange={setHasVisibleFeatureUpdates} />
					)}
					{/* NavSecondary */}
					<NavSecondary items={navSecondary} />
				</div>
			</SidebarContent>

			<SidebarFooter>
				<NavUser
					user={user}
					userPreference={rootData?.requestInfo?.userPrefs?.theme}
				/>
			</SidebarFooter>
		</>
	)
}

export function AppSidebar({
	onboardingProgress,
	trialStatus,
	extensionId,
	...props
}: React.ComponentProps<typeof Sidebar> & {
	onboardingProgress?: OnboardingProgressData | null
	trialStatus?: { isActive: boolean; daysRemaining: number }
	extensionId?: string
}) {
	const rootData = useRouteLoaderData<typeof rootLoader>('root')
	const location = useLocation()
	const [, setHasVisibleFeatureUpdates] = React.useState(true)
	const [isFeedbackModalOpen, setIsFeedbackModalOpen] = React.useState(false)
	const { open: commandOpen, setOpen: setCommandOpen } = useCommandPalette()
	const direction = useDirection()
	const { isMobile, setOpenMobile } = useSidebar()

	// On mobile the sidebar is an off-canvas sheet, so close it from the click
	// that navigates instead of leaving it covering the page the user moved to.
	const handleSidebarClick = (event: React.MouseEvent<HTMLDivElement>) => {
		if (!isMobile) return

		const link = (event.target as Element | null)?.closest('a[href]')
		// Links that open a new tab do not change the page.
		if (!link || link.getAttribute('target') === '_blank') return

		setOpenMobile(false)
	}

	const orgSlug =
		rootData?.userOrganizations?.currentOrganization?.organization.slug
	const organizationId =
		rootData?.userOrganizations?.currentOrganization?.organization.id
	const homePageId = rootData?.homePageId ?? null

	// Check if we're on profile or organizations routes
	const isProfileRoute = location.pathname === '/profile'
	const isSecurityRoute = location.pathname === '/security'
	const isOrganizationsRoute = location.pathname === '/organizations'
	const isAccountRoute =
		isProfileRoute || isSecurityRoute || isOrganizationsRoute

	const userData = rootData?.user
		? {
				name: rootData.user.name || rootData.user.username || 'User',
				email: rootData.user.username,
				avatar: rootData.user.image
					? `/resources/images?objectKey=${rootData.user.image.objectKey}`
					: '/avatars/user.jpg',
				roles: rootData.user.roles,
			}
		: {
				name: 'Guest',
				email: '',
				avatar: '/avatars/user.jpg',
				roles: [],
			}

	return (
		<>
			<Sidebar
				side={direction === 'rtl' ? 'right' : 'left'}
				collapsible="icon"
				{...props}
				className="overflow-hidden"
			>
				<FeedbackModal
					isOpen={isFeedbackModalOpen}
					onOpenChange={setIsFeedbackModalOpen}
				/>
				<div className="relative h-full" onClick={handleSidebarClick}>
					{/* Account Sidebar */}
					<motion.div
						initial={{
							x: isAccountRoute ? 0 : -300,
							opacity: isAccountRoute ? 1 : 0,
						}}
						animate={{
							x: isAccountRoute ? 0 : -300,
							opacity: isAccountRoute ? 1 : 0,
						}}
						transition={isAccountRoute ? spring.moderate : spring.moderate.exit}
						className="absolute inset-0 flex h-full flex-col"
						style={{ pointerEvents: isAccountRoute ? 'auto' : 'none' }}
						inert={!isAccountRoute ? true : undefined}
					>
						<AccountSidebar
							user={userData}
							location={location}
							orgSlug={orgSlug}
							docsUrl={rootData?.docsUrl}
							onFeedbackClick={() => setIsFeedbackModalOpen(true)}
						/>
					</motion.div>

					{/* Organization Sidebar */}
					<motion.div
						initial={{
							x: !isAccountRoute ? 0 : 300,
							opacity: !isAccountRoute ? 1 : 0,
						}}
						animate={{
							x: !isAccountRoute ? 0 : 300,
							opacity: !isAccountRoute ? 1 : 0,
						}}
						transition={
							!isAccountRoute ? spring.moderate : spring.moderate.exit
						}
						className="absolute inset-0 flex h-full flex-col"
						style={{ pointerEvents: !isAccountRoute ? 'auto' : 'none' }}
						inert={isAccountRoute ? true : undefined}
					>
						<OrganizationSidebar
							user={userData}
							location={location}
							onboardingProgress={onboardingProgress}
							orgSlug={orgSlug}
							organizationId={organizationId}
							homePageId={homePageId}
							favoriteNotes={rootData?.favoriteNotes}
							setHasVisibleFeatureUpdates={setHasVisibleFeatureUpdates}
							trialStatus={trialStatus}
							rootData={rootData}
							onFeedbackClick={() => setIsFeedbackModalOpen(true)}
							extensionId={extensionId}
							docsUrl={rootData?.docsUrl}
							commandOpen={commandOpen}
							setCommandOpen={setCommandOpen}
						/>
					</motion.div>
				</div>
			</Sidebar>
		</>
	)
}
