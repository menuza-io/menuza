import { storeUtmParams } from '@repo/analytics'
import {
	getImpersonationInfo,
	getUserId,
	logout,
	ORG_PERMISSIONS,
	requireUserWithOrganizationPermission,
} from '@repo/auth'
import { GITHUB_PROVIDER_NAME, providerNames } from '@repo/auth/constants'
import { cache, cachified } from '@repo/cache'
import {
	combineHeaders,
	getDomainUrl,
	getImgSrc,
	useNonce,
	makeTimings,
	time,
} from '@repo/common'
import { getCookieConsentState } from '@repo/common/cookie-consent'
import { operatorSharedCookieDomain } from '@repo/common/cookie-domain'
import { pipeHeaders } from '@repo/common/headers'
import { getSidebarState } from '@repo/common/sidebar-cookie'
import { getToast } from '@repo/common/toast'
import { installRequiredMessage } from '@repo/common/zod-defaults'
import { brand, getErrorTitle } from '@repo/config/brand'
import {
	and,
	asc,
	db,
	desc,
	eq,
	inArray,
	Organization,
	OrganizationLocation,
	OrganizationNote,
	OrganizationNoteFavorite,
	Permission,
	Role,
	User,
	UserImage,
	WebsitePage,
	_RoleToUser,
	_PermissionToRole,
} from '@repo/database'
import { getDirection } from '@repo/i18n'
import { honeypot } from '@repo/security'
import { generateSeoMeta, generateOrganizationSchema } from '@repo/seo'
import { DirectionProvider } from '@repo/ui'
import { ClientHintCheck, getHints } from '@repo/ui/client-hints'
import { EpicToaster } from '@repo/ui/sonner'
import { TooltipProvider } from '@repo/ui/tooltip'
import { MotionConfig } from 'motion/react'
import { OpenImgContextProvider } from 'openimg/react'
import {
	data,
	Links,
	Meta,
	Outlet,
	Scripts,
	ScrollRestoration,
	useLoaderData,
	useMatches,
	useRouteLoaderData,
} from 'react-router'
import { HoneypotProvider } from 'remix-utils/honeypot/react'
import { ENV } from 'varlock/env'
import { type Route } from './+types/root.ts'
import appleTouchIconAssetUrl from './assets/favicons/apple-touch-icon.png'
import faviconAssetUrl from './assets/favicons/favicon.svg'
import { NotFoundErrorBoundary } from './components/error-boundary.tsx'
import { ImpersonationBanner } from './components/impersonation-banner.tsx'
import { LeavePageDialog } from './components/leave-page-dialog.tsx'
import { PostHogAnalytics } from './components/posthog-analytics.tsx'
import { CookieConsentBanner } from './components/privacy-banner.tsx'
import { SaveBar, SaveBarGuard } from './components/save-bar.tsx'
import { useToast } from './components/toaster.tsx'
import iconsHref from './components/ui/icons/sprite.svg?url'
import {
	linguiServer,
	serializeLocaleCookie,
} from './modules/lingui/lingui.server.ts'
import { useOptionalTheme } from './routes/resources+/theme-switch.tsx'
import '@fontsource-variable/geist/wght.css'
import '@fontsource-variable/geist-mono/wght.css'
import './styles/tailwind.css'
import {
	HIDDEN_DISCOUNTS_NAV,
	type DiscountsNavAccess,
} from './utils/discounts/nav.ts'
import { getLaunchStatus } from './utils/env.server.ts'
import {
	HIDDEN_GIFT_CARD_NAV,
	type GiftCardNavAccess,
} from './utils/gift-cards/nav.ts'
import {
	HIDDEN_INVENTORY_NAV,
	type InventoryNavAccess,
} from './utils/inventory/nav.ts'
import {
	HIDDEN_LOYALTY_NAV,
	type LoyaltyNavAccess,
} from './utils/loyalty/nav.ts'
import { posthogMiddleware } from './utils/posthog.server.ts'
import {
	HIDDEN_PRINT_SHOP_NAV,
	type PrintShopNavAccess,
} from './utils/print/nav.ts'
import {
	HIDDEN_QR_ORDERING_NAV,
	type QrOrderingNavAccess,
} from './utils/qr/nav.ts'
import {
	HIDDEN_RESERVATIONS_NAV,
	type ReservationsNavAccess,
} from './utils/reservations/nav.ts'
import { seoConfig } from './utils/seo.ts'
import {
	HIDDEN_STAFFING_NAV,
	type StaffingNavAccess,
} from './utils/staffing/nav.ts'
import { countUnreadSupportRequests } from './utils/support.server.ts'
import { type Theme, getTheme } from './utils/theme.server.ts'

installRequiredMessage()

export const links: Route.LinksFunction = () => {
	return [
		// Preload critical assets
		{ rel: 'preload', href: iconsHref, as: 'image' },

		// Favicons
		{
			rel: 'icon',
			href: '/favicon.ico',
			sizes: '48x48',
		},
		{ rel: 'icon', type: 'image/svg+xml', href: faviconAssetUrl },
		{ rel: 'apple-touch-icon', href: appleTouchIconAssetUrl },
		{
			rel: 'manifest',
			href: '/site.webmanifest',
			crossOrigin: 'use-credentials',
		} as const,
	].filter(Boolean)
}

export const meta: Route.MetaFunction = ({ loaderData: data, location }) => {
	// If there's an error, return minimal meta tags
	if (!data) {
		return [
			{ title: getErrorTitle() },
			{ name: 'robots', content: 'noindex, nofollow' },
		]
	}

	// Get domain URL from request info
	const url = data.requestInfo
		? `${data.requestInfo.origin}${location.pathname}`
		: seoConfig.getSiteUrl()

	// Generate comprehensive SEO meta tags with Open Graph and Twitter Cards
	const seoMeta = generateSeoMeta({
		title: brand.name,
		description: brand.description,
		url,
		siteName: brand.name,
		image: seoConfig.getDefaults().image,
		twitter: {
			card: 'summary_large_image',
			site: brand.twitterHandle,
		},
		keywords: [
			'saas',
			'full-stack',
			'react',
			'typescript',
			'notes',
			'organization',
			'productivity',
		],
		robots: {
			index: data.env?.ALLOW_INDEXING !== false,
			follow: data.env?.ALLOW_INDEXING !== false,
			maxImagePreview: 'large',
		},
	})

	return seoMeta
}

export async function loader({ request, params }: Route.LoaderArgs) {
	const timings = makeTimings('root loader')
	const userId = await time(() => getUserId(request), {
		timings,
		type: 'getUserId',
		desc: 'getUserId in root',
	})
	const locale = await linguiServer.getLocale(request)
	const orgSlug = params.orgSlug

	const user = userId
		? await time(
				() =>
					cachified({
						key: `user:${userId}`,
						cache,
						// Reduced TTL for security-sensitive data (roles/permissions)
						// Cache invalidated on user updates via invalidateUserCache()
						ttl: 1000 * 60 * 1, // 1 minute
						getFreshValue: async () => {
							const [userRow] = await db
								.select({
									id: User.id,
									name: User.name,
									username: User.username,
									objectKey: UserImage.objectKey,
								})
								.from(User)
								.leftJoin(UserImage, eq(UserImage.userId, User.id))
								.where(eq(User.id, userId))
								.limit(1)
							if (!userRow) return null
							const roleRows = await db
								.select({ id: Role.id, name: Role.name })
								.from(_RoleToUser)
								.innerJoin(Role, eq(_RoleToUser.A, Role.id))
								.where(eq(_RoleToUser.B, userId))
							const roleIds = roleRows.map((r) => r.id)
							const permissionRows =
								roleIds.length > 0
									? await db
											.select({
												roleId: _PermissionToRole.B,
												entity: Permission.entity,
												action: Permission.action,
												access: Permission.access,
											})
											.from(_PermissionToRole)
											.innerJoin(
												Permission,
												eq(_PermissionToRole.A, Permission.id),
											)
											.where(inArray(_PermissionToRole.B, roleIds))
									: []

							const permissionsByRoleId = new Map<
								string,
								Array<{ entity: string; action: string; access: string }>
							>()
							for (const row of permissionRows) {
								let list = permissionsByRoleId.get(row.roleId)
								if (!list) {
									list = []
									permissionsByRoleId.set(row.roleId, list)
								}
								list.push({
									entity: row.entity,
									action: row.action,
									access: row.access,
								})
							}

							const roles = roleRows.map((role) => ({
								name: role.name,
								permissions: permissionsByRoleId.get(role.id) || [],
							}))
							return {
								id: userRow.id,
								name: userRow.name,
								username: userRow.username,
								image: userRow.objectKey
									? { objectKey: userRow.objectKey }
									: null,
								roles,
							}
						},
					}),
				{ timings, type: 'find user', desc: 'find user in root' },
			)
		: null
	if (userId && !user) {
		// The user is authenticated but we can't find them in the database.
		// Maybe they were deleted? Let's log them out.
		await logout({ request, redirectTo: '/' })
	}
	const honeyProps = await honeypot.getInputProps()
	const requestUrl = new URL(request.url)

	// Get sidebar state for marketing routes
	const isMarketingRoute = requestUrl.pathname.startsWith('/dashboard')
	const sidebarState = isMarketingRoute ? await getSidebarState(request) : null

	// Load user organizations with slug-based switching handled automatically
	const { getUserOrganizations, getUserOrganizationsWithSlugHandling } =
		await import('./utils/organization/organizations.server')
	const cachedOrganizations = user
		? await cachified({
				key: `user-organizations:${user.id}`,
				cache,
				// Memberships and permissions are security-sensitive. The matching
				// cache is invalidated by organization mutations and has a short TTL.
				ttl: 1000 * 60,
				getFreshValue: () => getUserOrganizations(user.id, true),
			})
		: undefined
	const userOrganizations = user
		? await getUserOrganizationsWithSlugHandling(
				user.id,
				orgSlug,
				cachedOrganizations,
			)
		: undefined

	const favoriteNotes = user
		? await cachified({
				key: `user-favorites:${user.id}`,
				cache,
				ttl: 1000 * 60 * 2, // 2 minutes
				getFreshValue: async () =>
					db
						.select({
							id: OrganizationNoteFavorite.id,
							noteId: OrganizationNoteFavorite.noteId,
							noteTitle: OrganizationNote.title,
							noteOrganizationId: OrganizationNote.organizationId,
							organizationSlug: Organization.slug,
						})
						.from(OrganizationNoteFavorite)
						.innerJoin(
							OrganizationNote,
							eq(OrganizationNoteFavorite.noteId, OrganizationNote.id),
						)
						.innerJoin(
							Organization,
							eq(OrganizationNote.organizationId, Organization.id),
						)
						.where(eq(OrganizationNoteFavorite.userId, user.id))
						.then((rows) =>
							rows.map((row) => ({
								id: row.id,
								noteId: row.noteId,
								note: {
									id: row.noteId,
									title: row.noteTitle,
									organizationId: row.noteOrganizationId,
									organization: { slug: row.organizationSlug },
								},
							})),
						),
			})
		: undefined

	const requestInfo = {
		hints: getHints(request),
		origin: getDomainUrl(request),
		path: requestUrl.pathname,
		userPrefs: {
			theme: getTheme(request),
		},
		sidebarState,
	}

	// Fetch request-specific data in parallel
	const [
		{ toast, headers: toastHeaders },
		utmResponse,
		impersonationInfo,
		cookieConsent,
	] = await Promise.all([
		getToast(request),
		storeUtmParams(request),
		getImpersonationInfo(request),
		getCookieConsentState(request),
	])

	// Resolve the home page id for the current org, so the sidebar can
	// deep-link the Branding sub-item directly to the home-page editor.
	// Best-effort: returns null if the user lacks website read access or
	// the org has no home page yet (freshly created orgs).
	const currentOrgId = userOrganizations?.currentOrganization?.organization.id
	let homePageId: string | null = null
	if (currentOrgId && userId) {
		const hasWebsiteAccess = await time(
			async () => {
				try {
					await requireUserWithOrganizationPermission(
						userId,
						currentOrgId,
						ORG_PERMISSIONS.READ_WEBSITE_ANY,
					)
					return true
				} catch {
					return false
				}
			},
			{ timings, type: 'check website permission', desc: 'check website perm' },
		)
		if (hasWebsiteAccess) {
			homePageId = await cachified({
				key: `home-page-id:${currentOrgId}`,
				cache,
				ttl: 1000 * 60 * 2,
				getFreshValue: async () => {
					const [row] = await db
						.select({ id: WebsitePage.id })
						.from(WebsitePage)
						.where(
							and(
								eq(WebsitePage.organizationId, currentOrgId),
								eq(WebsitePage.isHomePage, true),
							),
						)
						.limit(1)
					return row?.id ?? null
				},
			})
		}
	}

	const currentOrgSlug =
		userOrganizations?.currentOrganization?.organization.slug
	// One active-location decision per request (#226): the locations this
	// member may see, the link or remembered choice, and the cookie to write.
	const orgLocations =
		currentOrgId && userId
			? await db
					.select({
						id: OrganizationLocation.id,
						name: OrganizationLocation.name,
						slug: OrganizationLocation.slug,
						isDefault: OrganizationLocation.isDefault,
						isActive: OrganizationLocation.isActive,
					})
					.from(OrganizationLocation)
					.where(eq(OrganizationLocation.organizationId, currentOrgId))
					.orderBy(
						desc(OrganizationLocation.isDefault),
						asc(OrganizationLocation.createdAt),
					)
			: []
	const activeLocation =
		currentOrgId && currentOrgSlug && userId
			? await (
					await import('./utils/location/active-location.server.ts')
				).resolveActiveLocationState({
					request,
					userId,
					organizationId: currentOrgId,
					orgSlug: currentOrgSlug,
					locations: orgLocations,
				})
			: null
	const locations = activeLocation?.visibleLocations ?? []
	const activeLocationId = activeLocation?.activeLocationId ?? 'all'
	const activeLocationIds = activeLocation?.activeLocationIds ?? []

	// Staff nav links: shown only when the org-level staffing flags and the
	// member's permissions both allow it. Best-effort and briefly cached; every
	// staffing route enforces the same checks itself, so a stale or failed
	// lookup can only hide links, never grant access.
	let staffingNav: StaffingNavAccess = HIDDEN_STAFFING_NAV
	if (currentOrgId && userId) {
		const staffingAccess = await import('./utils/staffing/access.server.ts')
		staffingNav = await time(
			async () => {
				try {
					return await cachified({
						key: `staffing-nav:${currentOrgId}:${userId}`,
						cache,
						ttl: 1000 * 30,
						getFreshValue: () =>
							staffingAccess.getStaffingNavAccess(userId, currentOrgId),
					})
				} catch {
					return HIDDEN_STAFFING_NAV
				}
			},
			{ timings, type: 'staffing nav', desc: 'staffing nav access' },
		)
	}

	let reservationsNav: ReservationsNavAccess = HIDDEN_RESERVATIONS_NAV
	if (currentOrgId && userId) {
		const reservationsAccess =
			await import('./utils/reservations/access.server.ts')
		reservationsNav = await time(
			async () => {
				try {
					return await cachified({
						key: `reservations-nav:${currentOrgId}:${userId}`,
						cache,
						ttl: 1000 * 30,
						getFreshValue: () =>
							reservationsAccess.getReservationsNavAccess(userId, currentOrgId),
					})
				} catch {
					return HIDDEN_RESERVATIONS_NAV
				}
			},
			{ timings, type: 'reservations nav', desc: 'reservations nav access' },
		)
	}

	let loyaltyNav: LoyaltyNavAccess = HIDDEN_LOYALTY_NAV
	if (currentOrgId && userId) {
		const loyaltyAccess = await import('./utils/loyalty/access.server.ts')
		loyaltyNav = await time(
			async () => {
				try {
					return await cachified({
						key: `loyalty-nav:${currentOrgId}:${userId}`,
						cache,
						ttl: 1000 * 30,
						getFreshValue: () =>
							loyaltyAccess.getLoyaltyNavAccess(userId, currentOrgId),
					})
				} catch (error) {
					// Hide the section rather than fail every page, but leave a trace.
					console.error(
						'Loyalty nav access failed',
						error instanceof Error ? error.message : 'unknown error',
					)
					return HIDDEN_LOYALTY_NAV
				}
			},
			{ timings, type: 'loyalty nav', desc: 'loyalty nav access' },
		)
	}

	let printShopNav: PrintShopNavAccess = HIDDEN_PRINT_SHOP_NAV
	if (currentOrgId && userId) {
		const printAccess = await import('./utils/print/access.server.ts')
		printShopNav = await time(
			async () => {
				try {
					return await cachified({
						key: `print-shop-nav:${currentOrgId}:${userId}`,
						cache,
						ttl: 1000 * 30,
						getFreshValue: () =>
							printAccess.getPrintShopNavAccess(userId, currentOrgId),
					})
				} catch {
					return HIDDEN_PRINT_SHOP_NAV
				}
			},
			{ timings, type: 'print shop nav', desc: 'print shop nav access' },
		)
	}

	// Marketing's flag-gated tabs (#98 Audiences): shown only while the flag is on.
	let marketingNav = {
		audiences: false,
		customerApp: false,
		links: false,
		calendar: false,
	}
	if (currentOrgId && userId) {
		const marketingFlags =
			await import('./utils/marketing/marketing-flags.server.ts')
		const customerAppPanel =
			await import('./utils/customer-apps/panel.server.ts')
		marketingNav = await time(
			async () => {
				try {
					return await cachified({
						key: `marketing-nav:${currentOrgId}`,
						cache,
						ttl: 1000 * 30,
						getFreshValue: async () => {
							const features =
								await marketingFlags.getMarketingFeatures(currentOrgId)
							return {
								audiences: features.audiences,
								// The Customer app panel (#196): flag on and an app exists.
								customerApp:
									await customerAppPanel.customerAppPanelAvailable(
										currentOrgId,
									),
								// Short links (#159) and the seasonal calendar (#152).
								links: features.shortLinks,
								calendar: features.calendar,
							}
						},
					})
				} catch {
					return {
						audiences: false,
						customerApp: false,
						links: false,
						calendar: false,
					}
				}
			},
			{ timings, type: 'marketing nav', desc: 'marketing nav flags' },
		)
	}

	let qrOrderingNav: QrOrderingNavAccess = HIDDEN_QR_ORDERING_NAV
	if (currentOrgId && userId) {
		const qrAccess = await import('./utils/qr/access.server.ts')
		qrOrderingNav = await time(
			async () => {
				try {
					return await cachified({
						key: `qr-ordering-nav:${currentOrgId}:${userId}`,
						cache,
						ttl: 1000 * 30,
						getFreshValue: () =>
							qrAccess.getQrOrderingNavAccess(userId, currentOrgId),
					})
				} catch {
					return HIDDEN_QR_ORDERING_NAV
				}
			},
			{ timings, type: 'qr ordering nav', desc: 'qr ordering nav access' },
		)
	}

	let discountsNav: DiscountsNavAccess = HIDDEN_DISCOUNTS_NAV
	if (currentOrgId && userId) {
		const discountsAccess = await import('./utils/discounts/access.server.ts')
		discountsNav = await time(
			async () => {
				try {
					return await cachified({
						key: `discounts-nav:${currentOrgId}:${userId}`,
						cache,
						ttl: 1000 * 30,
						getFreshValue: () =>
							discountsAccess.getDiscountsNavAccess(userId, currentOrgId),
					})
				} catch {
					return HIDDEN_DISCOUNTS_NAV
				}
			},
			{ timings, type: 'discounts nav', desc: 'discounts nav access' },
		)
	}

	let giftCardsNav: GiftCardNavAccess = HIDDEN_GIFT_CARD_NAV
	if (currentOrgId && userId) {
		const giftCardsAccess = await import('./utils/gift-cards/access.server.ts')
		giftCardsNav = await time(
			async () => {
				try {
					return await cachified({
						key: `gift-cards-nav:${currentOrgId}:${userId}`,
						cache,
						ttl: 1000 * 30,
						getFreshValue: () =>
							giftCardsAccess.getGiftCardNavAccess(userId, currentOrgId),
					})
				} catch {
					return HIDDEN_GIFT_CARD_NAV
				}
			},
			{ timings, type: 'gift cards nav', desc: 'gift cards nav access' },
		)
	}

	let inventoryNav: InventoryNavAccess = HIDDEN_INVENTORY_NAV
	if (currentOrgId && userId) {
		const inventoryAccess = await import('./utils/inventory/access.server.ts')
		inventoryNav = await time(
			async () => {
				try {
					return await cachified({
						key: `inventory-nav:${currentOrgId}:${userId}`,
						cache,
						ttl: 1000 * 30,
						getFreshValue: () =>
							inventoryAccess.getInventoryNavAccess(userId, currentOrgId),
					})
				} catch (error) {
					// Hide the section rather than fail every page, but leave a trace.
					console.error(
						'Inventory nav access failed',
						error instanceof Error ? error.message : 'unknown error',
					)
					return HIDDEN_INVENTORY_NAV
				}
			},
			{ timings, type: 'inventory nav', desc: 'inventory nav access' },
		)
	}

	const utmHeaders = utmResponse?.headers || {}
	const hasConfiguredProvider = ({
		clientId,
		clientSecret,
		redirectUri,
	}: {
		clientId: string | undefined
		clientSecret: string | undefined
		redirectUri: string | undefined
	}) => {
		const value = clientId?.trim()
		if (!value || !clientSecret?.trim() || !redirectUri?.trim()) return false
		return (
			process['env'].MOCKS === 'true' ||
			ENV.NODE_ENV !== 'production' ||
			!value.startsWith('MOCK_')
		)
	}
	const configuredProviders = providerNames.filter((providerName) =>
		hasConfiguredProvider(
			providerName === GITHUB_PROVIDER_NAME
				? {
						clientId: ENV.GITHUB_CLIENT_ID,
						clientSecret: ENV.GITHUB_CLIENT_SECRET,
						redirectUri: ENV.GITHUB_REDIRECT_URI,
					}
				: {
						clientId: ENV.GOOGLE_CLIENT_ID,
						clientSecret: ENV.GOOGLE_CLIENT_SECRET,
						redirectUri: ENV.GOOGLE_REDIRECT_URI,
					},
		),
	)

	// Replies waiting under Support (#406), for the badge in Help. Never blocks
	// the page: a failed count is no badge.
	const supportUnread = user
		? await countUnreadSupportRequests(
				user.id,
				userOrganizations?.currentOrganization?.organization.id,
			).catch(() => 0)
		: 0

	return data(
		{
			user,
			requestInfo,
			toast,
			honeyProps,
			locale,
			userOrganizations,
			locations,
			activeLocationId,
			activeLocationIds,
			favoriteNotes,
			impersonationInfo,
			cookieConsent,
			launchStatus: getLaunchStatus(),
			operatorCookieDomain: operatorSharedCookieDomain(request) ?? null,
			docsUrl: ENV.DOCS_URL?.trim() || null,
			whatsNewUrl: ENV.WHATS_NEW_URL?.trim() || ENV.DOCS_URL?.trim() || null,
			supportUnread,
			configuredProviders,
			homePageId,
			staffingNav,
			reservationsNav,
			loyaltyNav,
			printShopNav,
			marketingNav,
			qrOrderingNav,
			discountsNav,
			giftCardsNav,
			inventoryNav,
			env: {
				NODE_ENV: ENV.NODE_ENV,
				ALLOW_INDEXING: ENV.ALLOW_INDEXING,
				POSTHOG_PROJECT_TOKEN: ENV.POSTHOG_PROJECT_TOKEN,
				POSTHOG_HOST: ENV.POSTHOG_HOST,
				COMMIT_SHA: ENV.COMMIT_SHA,
			},
		},
		{
			headers: combineHeaders(
				{
					'Server-Timing': timings.toString(),
					'Set-Cookie': await serializeLocaleCookie(locale, request),
				},
				activeLocation?.rememberCookie
					? { 'Set-Cookie': activeLocation.rememberCookie }
					: {},
				toastHeaders,
				utmHeaders,
			),
		},
	)
}

export const headers: Route.HeadersFunction = pipeHeaders

export const middleware: Route.MiddlewareFunction[] = [posthogMiddleware]

function Document({
	children,
	nonce,
	theme = 'dark',
	env = {},
}: {
	children: React.ReactNode
	nonce: string
	theme?: Theme
	env?: Record<string, any>
}) {
	const allowIndexing = env.ALLOW_INDEXING !== false
	const data = useRouteLoaderData<typeof loader>('root')
	const locale = data?.locale ?? 'en'
	const direction = getDirection(locale)

	// Generate Organization structured data for better SEO
	const organizationSchema = generateOrganizationSchema({
		name: brand.companyName,
		url: brand.url,
		description: brand.description,
		email: brand.supportEmail,
		sameAs: brand.twitterHandle
			? [`https://twitter.com/${brand.twitterHandle.replace('@', '')}`]
			: [],
	})

	return (
		<html
			lang={locale ?? 'en'}
			dir={direction}
			className={`${theme} h-full overflow-x-hidden`}
			style={
				{
					'--header-height': '2.875rem',
				} as unknown as React.CSSProperties
			}
		>
			<head>
				<ClientHintCheck
					nonce={nonce}
					cookieDomain={data?.operatorCookieDomain ?? undefined}
				/>
				<Meta />
				<meta charSet="utf-8" />
				<meta name="viewport" content="width=device-width,initial-scale=1" />
				{allowIndexing ? null : (
					<meta name="robots" content="noindex, nofollow" />
				)}
				<script
					type="application/ld+json"
					dangerouslySetInnerHTML={{
						__html: JSON.stringify(organizationSchema).replace(/</g, '\\u003c'),
					}}
				/>
				<Links nonce={nonce} />
			</head>
			<body className="bg-background text-foreground">
				<a
					href="#main-content"
					className="focus:bg-background focus:ring-ring sr-only focus:not-sr-only focus:absolute focus:top-4 focus:left-4 focus:z-50 focus:px-4 focus:py-2 focus:ring-2"
				>
					Skip to main content
				</a>
				<DirectionProvider direction={direction}>{children}</DirectionProvider>
				<script
					nonce={nonce}
					dangerouslySetInnerHTML={{
						__html: `window.ENV = ${JSON.stringify(env).replace(/</g, '\\u003c')}`,
					}}
				/>
				<ScrollRestoration nonce={nonce} />
				{/* Load scripts with optimal timing - defer non-critical scripts */}
				<Scripts nonce={nonce} />
			</body>
		</html>
	)
}

export function Layout({ children }: { children: React.ReactNode }) {
	// if there was an error running the loader, data could be missing
	const nonce = useNonce()
	const theme = useOptionalTheme() || 'dark'

	// For non-marketing routes, use the regular Document with App component
	return (
		<Document nonce={nonce} theme={theme}>
			{children}
		</Document>
	)
}

function AppWithProviders() {
	const data = useLoaderData<typeof loader>()
	useToast(data.toast)
	const organizationId =
		data.userOrganizations?.currentOrganization?.organization.id
	// The shared-tablet time clock is a counter appliance: no cookie banner, no
	// toasts and no analytics on it (see `routes/kiosk.tsx`).
	const isKiosk = useMatches().some(
		(match) => (match.handle as { kiosk?: boolean } | undefined)?.kiosk,
	)

	return (
		// `reducedMotion="user"` makes every Motion transform and layout animation
		// in the app (sidebar slide, update cards, bell, fluid hover) honor the
		// OS "reduce motion" setting; opacity fades still play.
		<MotionConfig reducedMotion="user">
			<HoneypotProvider {...data.honeyProps}>
				{isKiosk ? null : (
					<PostHogAnalytics
						consent={data.cookieConsent}
						userId={data.user?.id}
						organizationId={organizationId}
					/>
				)}
				<OpenImgContextProvider
					optimizerEndpoint="/resources/images"
					getSrc={getImgSrc}
				>
					<div className="flex min-h-svh flex-col">
						{data.impersonationInfo && (
							<ImpersonationBanner impersonationInfo={data.impersonationInfo} />
						)}
						<div className="flex min-h-0 flex-1 flex-col">
							<TooltipProvider>
								<Outlet />
							</TooltipProvider>
						</div>
					</div>
					<LeavePageDialog />
					<SaveBar />
					<SaveBarGuard />
					{isKiosk ? null : <EpicToaster />}
					{isKiosk ? null : (
						<CookieConsentBanner consent={data.cookieConsent} />
					)}
				</OpenImgContextProvider>
			</HoneypotProvider>
		</MotionConfig>
	)
}

export default AppWithProviders

// this is a last resort error boundary. There's not much useful information we
// can offer at this level, but a 404 (for example an unknown organization slug)
// still gets a way back into the app.
export const ErrorBoundary = NotFoundErrorBoundary
