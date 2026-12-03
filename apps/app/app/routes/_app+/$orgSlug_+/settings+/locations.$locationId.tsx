import { Trans } from '@lingui/macro'
import { requireUserId } from '@repo/auth'
import { ALCOHOL_ONLINE_VALUES } from '@repo/common/alcohol-rules'
import { courseSettingsJson } from '@repo/common/kitchen-ticket'
import { getLocationCurrency } from '@repo/common/location-currency'
import {
	type DeliveryProvider,
	type DeliveryZone,
	DEFAULT_DELIVERY_CONFIG,
	DEFAULT_DELIVERY_ZONE,
	resolveTipSettings,
} from '@repo/common/location-types'
import { planHoursClosures } from '@repo/common/ordering-hours'
import { parseStrictOrderNumberFormat } from '@repo/common/pos-orders'
import {
	cleanGoogleReviewUrl,
	REVIEW_URL_MAX_LENGTH,
} from '@repo/common/receipt-extras'
import {
	defaultServiceFeeSettings,
	serviceFeeSettingsSchema,
} from '@repo/common/service-fee'
import { parseSiteLocalesConfig } from '@repo/common/site-locales'
import { redirectWithToast } from '@repo/common/toast'
import { and, asc, db, eq, ne, OrganizationLocation } from '@repo/database'
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@repo/ui/alert-dialog'
import { Button } from '@repo/ui/button'
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@repo/ui/card'
import { Icon } from '@repo/ui/icon'
import { useState } from 'react'
import {
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
	Link,
	useFetcher,
	useLoaderData,
	useSearchParams,
} from 'react-router'
import { z } from 'zod'
import { GoogleListingTab } from '#app/components/gbp/google-listing-tab.tsx'
import { LocationCateringCard } from '#app/components/locations/location-catering-card.tsx'
import {
	type InitialLocationData,
	LocationForm,
} from '#app/components/locations/location-form.tsx'
import { LocationOrderAlertsCard } from '#app/components/locations/location-order-alerts-card.tsx'
import { LocationSeasonCard } from '#app/components/locations/location-season-card.tsx'
import { LocationUnstartedCallCard } from '#app/components/locations/location-unstarted-call-card.tsx'
import { LocationWebsiteCard } from '#app/components/locations/location-website-card.tsx'
import { type OrderPolicyValues } from '#app/components/locations/order-policies-card.tsx'
import { CopyLocationOverridesDialog } from '#app/components/menu/copy-location-overrides-dialog.tsx'
import { syncLocationBilling } from '#app/utils/billing/location-billing.server.ts'
import { gbpFlags } from '#app/utils/gbp/context.server.ts'
import { enqueueGbpPush } from '#app/utils/gbp/sync.server.ts'
import { isStoreSettingsEnabled } from '#app/utils/integrations/flags.server.ts'
import { loadLocationPolicyView } from '#app/utils/location/chain-defaults.server.ts'
import {
	firstZoneTableProblem,
	parseZonesJson,
	zoneTableProblemMessage,
} from '#app/utils/location/delivery-zones.ts'
import { ensureLocationCoordinates } from '#app/utils/location/geocoder.server.ts'
import { savedHoursWarnings } from '#app/utils/location/hours-warnings.server.ts'
import { lockedSettingsChangedByFormSave } from '#app/utils/location/location-settings.server.ts'
import { recordClosures } from '#app/utils/location/ordering-pause-history.server.ts'
import { locationTaxInputFields } from '#app/utils/location/tax-settings.ts'
import { safeEnqueueMenuSync } from '#app/utils/menu/menu-sync.server.ts'
import {
	type CheckoutRulesBundle,
	orderCapsFormFromRecord,
	packagingFeeFormFromRecord,
	parseCheckoutRulesFields,
	pickupInstructionsFromRecord,
} from '#app/utils/orders/checkout-rules-settings.ts'
import {
	feeFormFromSettings,
	parseCheckoutSettingsFields,
	tipFormFromSettings,
} from '#app/utils/orders/checkout-settings.ts'
import {
	isGuestCancelEnabled,
	isManualAcceptanceEnabled,
} from '#app/utils/orders/order-policies.server.ts'
import { parseOrderPolicyFields } from '#app/utils/orders/order-policy-settings.ts'
import {
	orderingSettingsFormFromRecord,
	parseOrderingSettingsFields,
} from '#app/utils/orders/ordering-settings.ts'
import { isPackagingFeeEnabled } from '#app/utils/orders/packaging-fee.server.ts'
import { isPrayerPauseEnabled } from '#app/utils/orders/prayer-pause.server.ts'
import { isServiceFeeEnabled } from '#app/utils/orders/service-fee.server.ts'
import { buildSlotLimitsContext } from '#app/utils/orders/slot-limits.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	requireUserWithOrganizationPermission,
	ORG_PERMISSIONS,
} from '#app/utils/organization/permissions.server.ts'
import { deleteScopeData } from '#app/utils/phone-agent/phone-agent.server.ts'
import {
	isReservationsFeatureEnabled,
	notifyReservationsContextChanged,
} from '#app/utils/reservations/access.server.ts'
import { checkLocationReservationsDeleteGuard } from '#app/utils/reservations/region-guard.server.ts'
import {
	localizedRecord,
	organizationCurrency,
	storedCuisineKeys,
} from '#app/utils/seo/cuisine-form.server.ts'
import { addLocationPageRedirect } from '#app/utils/seo/landing-pages.server.ts'
import { purgeOrganizationSiteCache } from '#app/utils/sites/kv-cache.server.ts'

const LocationInputSchema = z.object({
	name: z.string().min(1, 'Location name is required'),
	slug: z
		.string()
		.min(1, 'URL slug is required')
		.regex(
			/^[a-z0-9]+(?:-[a-z0-9]+)*$/,
			'Slug must contain only lowercase letters, numbers, and hyphens',
		),
	phone: z.string().optional(),
	email: z.string().optional(),
	timezone: z.string().default('America/New_York'),
	taxRate: z.coerce.number().min(0).default(0),
	...locationTaxInputFields,
	isActive: z.preprocess((val) => val === 'true' || val === true, z.boolean()),
	isDefault: z.preprocess((val) => val === 'true' || val === true, z.boolean()),
	temporarilyClosed: z.preprocess(
		(val) => val === 'true' || val === true,
		z.boolean().default(false),
	),
	temporarilyClosedUntil: z
		.string()
		.optional()
		.transform((val) => {
			const trimmed = (val ?? '').trim()
			return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null
		}),
	address: z.string().optional(),
	storeHours: z.string().optional(),
	onlineHours: z.string().optional(),
	specialHours: z.string().optional(),
	prepTime: z.coerce.number().min(0).default(15),
	largeOrderThreshold: z.coerce.number().min(0).default(100),
	largeOrderThresholdType: z.string().default('dollars'),
	largeOrderExtraPrepTime: z.coerce.number().min(0).default(15),
	fulfillmentOptions: z.string().optional(),
	inHouseTips: z.string().optional(),
	scheduling: z.string().optional(),
	deliveryConfig: z.string().optional(),
	deliveryZones: z.string().optional(),
	courseSettings: z.string().optional(),
	alcoholOnline: z.enum(ALCOHOL_ONLINE_VALUES).optional(),
	googleReviewUrl: z.string().max(REVIEW_URL_MAX_LENGTH).optional(),
	orderNumberFormat: z.string().optional(),
	orderingSettings: z.string().optional(),
})

export async function loader({ request, params }: LoaderFunctionArgs) {
	await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
		siteLocales: true,
		siteDefaultLocale: true,
		dataRegion: true,
		cuisines: true,
		priceRange: true,
	})

	await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.READ_SETTINGS_ANY,
	)

	const locationId = params.locationId
	if (!locationId) {
		throw new Response('Location ID is required', { status: 400 })
	}

	const record = await db.query.OrganizationLocation.findFirst({
		where: and(
			eq(OrganizationLocation.organizationId, organization.id),
			eq(OrganizationLocation.id, locationId),
		),
	})

	if (!record) {
		throw new Response('Location not found', { status: 404 })
	}

	const parseJson = <T,>(str: string | null): T | null => {
		if (!str) return null
		try {
			return JSON.parse(str) as T
		} catch {
			return null
		}
	}

	const savedHours = savedHoursWarnings(record)

	const location: InitialLocationData = {
		id: record.id,
		name: record.name,
		slug: record.slug,
		phone: record.phone,
		timezone: record.timezone,
		taxRate: record.taxRate,
		taxInclusive: record.taxInclusive,
		vatNumber: record.vatNumber,
		isActive: record.isActive,
		isDefault: record.isDefault,
		temporarilyClosed: record.temporarilyClosed ?? false,
		savedHoursFingerprint: savedHours.fingerprint,
		hoursWarningsDismissed: savedHours.dismissed,
		temporarilyClosedUntil: record.temporarilyClosedUntil
			? record.temporarilyClosedUntil.toISOString().slice(0, 10)
			: null,
		prepTime: record.prepTime,
		largeOrderThreshold: record.largeOrderThreshold ?? 100,
		largeOrderThresholdType: record.largeOrderThresholdType,
		largeOrderExtraPrepTime: record.largeOrderExtraPrepTime,
		address: parseJson(record.address),
		storeHours: parseJson(record.storeHours),
		onlineHours: parseJson(record.onlineHours),
		specialHours: parseJson(record.specialHours),
		fulfillmentOptions: parseJson(record.fulfillmentOptions),
		inHouseTips: parseJson(record.inHouseTips),
		scheduling: parseJson(record.scheduling),
		deliveryConfig: (() => {
			const parsed = parseJson<Record<string, any>>(record.deliveryConfig)
			if (!parsed) return DEFAULT_DELIVERY_CONFIG
			return {
				providers:
					Array.isArray(parsed.providers) && parsed.providers.length > 0
						? (parsed.providers as DeliveryProvider[])
						: DEFAULT_DELIVERY_CONFIG.providers,
				estimatedDeliveryTimeMin:
					parsed.estimatedDeliveryTimeMin ??
					parsed.estimatedTimeMin ??
					DEFAULT_DELIVERY_CONFIG.estimatedDeliveryTimeMin,
				estimatedDeliveryTimeMax:
					parsed.estimatedDeliveryTimeMax ??
					parsed.estimatedTimeMax ??
					DEFAULT_DELIVERY_CONFIG.estimatedDeliveryTimeMax,
				...(parsed.zonePriority === 'order' ||
				parsed.zonePriority === 'cheapest'
					? { zonePriority: parsed.zonePriority as 'order' | 'cheapest' }
					: {}),
			}
		})(),
		courseSettings: record.courseSettings,
		alcoholOnline: record.alcoholOnline,
		googleReviewUrl: record.googleReviewUrl,
		orderNumberFormat: record.orderNumberFormat,
		deliveryZones: (() => {
			const parsed = parseJson<DeliveryZone[]>(record.deliveryZones)
			return Array.isArray(parsed) && parsed.length > 0
				? parsed
				: [DEFAULT_DELIVERY_ZONE]
		})(),
	}

	const reservationsEnabled = await isReservationsFeatureEnabled(
		organization.id,
		'enabled',
	)

	const [guestCancelEnabled, acceptanceEnabled] = await Promise.all([
		isGuestCancelEnabled(organization.id),
		isManualAcceptanceEnabled(organization.id),
	])
	const orderPolicies =
		guestCancelEnabled || acceptanceEnabled
			? {
					flags: {
						guestCancel: guestCancelEnabled,
						acceptance: acceptanceEnabled,
					},
					currency: organization.dataRegion === 'ksa' ? 'SAR' : 'USD',
					initial: {
						guestCancelMinutes: String(record.guestCancelMinutes ?? 0),
						guestCancelScheduledLeadMinutes:
							record.guestCancelScheduledLeadMinutes == null
								? ''
								: String(record.guestCancelScheduledLeadMinutes),
						orderAcceptanceMode:
							record.orderAcceptanceMode === 'manual' ? 'manual' : 'auto',
						orderAcceptanceTimeoutMinutes: String(
							record.orderAcceptanceTimeoutMinutes,
						),
						orderAcceptanceMinTotal:
							record.orderAcceptanceMinTotalCents == null
								? ''
								: (record.orderAcceptanceMinTotalCents / 100).toFixed(2),
						orderAcceptanceScheduledOnly: record.orderAcceptanceScheduledOnly,
					} satisfies OrderPolicyValues,
				}
			: undefined

	// Tip choices (#118) always; the service fee (#123) while its flag is on.
	// The currency is the one the order context gives this location.
	const checkoutCurrency =
		organization.dataRegion === 'ksa'
			? 'SAR'
			: getLocationCurrency(location.address)
	const serviceFeeEnabled = await isServiceFeeEnabled(organization.id)
	const savedFee = (() => {
		const parsed = serviceFeeSettingsSchema.safeParse(
			parseJson<unknown>(record.serviceFee),
		)
		return parsed.success
			? parsed.data
			: defaultServiceFeeSettings(checkoutCurrency)
	})()
	const checkoutSettings = {
		currency: checkoutCurrency,
		serviceFeeEnabled,
		tips: tipFormFromSettings(
			resolveTipSettings(record.tipSettings, checkoutCurrency),
			checkoutCurrency,
		),
		fee: feeFormFromSettings(savedFee, checkoutCurrency),
	}

	const [slotLimitsFlag, prayerPauseFlag] = await Promise.all([
		buildSlotLimitsContext(organization.id).then((ctx) => ctx.enabled),
		isPrayerPauseEnabled(organization.id),
	])
	const orderingSettings = {
		slotLimitsEnabled: slotLimitsFlag,
		prayerPauseEnabled: prayerPauseFlag,
		initial: orderingSettingsFormFromRecord({
			onlineOrderingSettings: parseJson(record.onlineOrderingSettings),
			slotLimitSettings: parseJson(record.slotLimitSettings),
			prepSchedule: parseJson(record.prepSchedule),
			prayerPauseSettings: parseJson(record.prayerPauseSettings),
			// A location that never saved the new large-order settings starts
			// from its old single threshold.
			legacyLargeOrder: {
				largeOrderThreshold: record.largeOrderThreshold,
				largeOrderThresholdType: record.largeOrderThresholdType,
				largeOrderExtraPrepTime: record.largeOrderExtraPrepTime,
			},
		}),
	}

	const siteLocales = parseSiteLocalesConfig(
		organization.siteLocales,
		organization.siteDefaultLocale,
	)
	const packagingFeeEnabled = await isPackagingFeeEnabled(organization.id)
	const checkoutRules = {
		packagingFeeEnabled,
		currency: checkoutCurrency,
		locales: siteLocales.locales,
		defaultLocale: siteLocales.defaultLocale,
		initial: {
			pickupInstructions: pickupInstructionsFromRecord(
				record.pickupInstructions,
				siteLocales.defaultLocale,
			),
			orderCaps: orderCapsFormFromRecord(parseJson(record.orderCaps)),
			packagingFee: packagingFeeFormFromRecord(
				parseJson(record.packagingFee),
				checkoutCurrency,
			),
		} satisfies CheckoutRulesBundle,
	}

	const allLocations = await db
		.select({
			id: OrganizationLocation.id,
			name: OrganizationLocation.name,
		})
		.from(OrganizationLocation)
		.where(eq(OrganizationLocation.organizationId, organization.id))
		.orderBy(asc(OrganizationLocation.name))

	// Chain defaults (#417): what head office locked, and where this location
	// differs from a default.
	const policy = await loadLocationPolicyView(
		{
			id: organization.id,
			slug: organization.slug,
			dataRegion: organization.dataRegion || 'us',
		},
		record.id,
	)

	// Website card (#137, #182): cuisine override and the location's page.
	const websiteLocales = parseSiteLocalesConfig(
		organization.siteLocales,
		organization.siteDefaultLocale,
	)
	const website = {
		cuisines: storedCuisineKeys(record.cuisines),
		priceRange: record.priceRange ?? null,
		organizationCuisines: storedCuisineKeys(organization.cuisines),
		organizationPriceRange: organization.priceRange ?? null,
		currency: organizationCurrency(organization.dataRegion),
		pageEnabled: record.sitePageEnabled,
		intro: localizedRecord(record.siteIntro, websiteLocales.defaultLocale),
		seoTitle: record.siteSeoTitle ?? '',
		seoDescription: record.siteSeoDescription ?? '',
		locales: websiteLocales.locales,
	}

	const gbp = await gbpFlags(organization.id)

	return {
		organization,
		location,
		website,
		reservationsEnabled,
		allLocations,
		orderPolicies,
		checkoutSettings,
		orderingSettings,
		checkoutRules,
		policy,
		gbpSyncEnabled: gbp.sync,
	}
}

export async function action({ request, params }: ActionFunctionArgs) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
		dataRegion: true,
		hasProvisionedDb: true,
		// The default language is the fallback of the pickup instructions.
		siteLocales: true,
		siteDefaultLocale: true,
	})

	await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)

	const locationId = params.locationId
	if (!locationId) {
		return { error: 'Location ID is required' }
	}

	const formData = await request.formData()
	const intent = formData.get('intent')

	// "Dismiss until the hours change" (#275): stored against the fingerprint of
	// the saved hours, and only when the editor showed exactly those hours.
	if (intent === 'dismiss-hours-warnings') {
		const [existing] = await db
			.select({
				storeHours: OrganizationLocation.storeHours,
				onlineHours: OrganizationLocation.onlineHours,
				specialHours: OrganizationLocation.specialHours,
			})
			.from(OrganizationLocation)
			.where(
				and(
					eq(OrganizationLocation.id, locationId),
					eq(OrganizationLocation.organizationId, organization.id),
				),
			)
			.limit(1)
		if (!existing) {
			return Response.json({ error: 'Location not found' }, { status: 404 })
		}
		const { fingerprint } = savedHoursWarnings(existing)
		if (formData.get('fingerprint') !== fingerprint) {
			return Response.json({ error: 'hours_changed' }, { status: 409 })
		}
		await db
			.update(OrganizationLocation)
			.set({ hoursWarningsDismissedFor: fingerprint })
			.where(
				and(
					eq(OrganizationLocation.id, locationId),
					eq(OrganizationLocation.organizationId, organization.id),
				),
			)
		return Response.json({ ok: true })
	}

	if (intent === 'delete-location') {
		const [existingLocation] = await db
			.select({
				id: OrganizationLocation.id,
				isDefault: OrganizationLocation.isDefault,
			})
			.from(OrganizationLocation)
			.where(
				and(
					eq(OrganizationLocation.id, locationId),
					eq(OrganizationLocation.organizationId, organization.id),
				),
			)
			.limit(1)

		if (!existingLocation) {
			return Response.json({ error: 'Location not found' }, { status: 404 })
		}

		const deleteGuard = await checkLocationReservationsDeleteGuard({
			organizationId: organization.id,
			dataRegion: organization.dataRegion,
			hasProvisionedDb: organization.hasProvisionedDb,
			locationId,
		})
		if (!deleteGuard.allowed) {
			return Response.json(
				{
					error: deleteGuard.error,
					futureReservations: deleteGuard.futureReservations,
				},
				{ status: deleteGuard.status },
			)
		}

		await db
			.delete(OrganizationLocation)
			.where(
				and(
					eq(OrganizationLocation.id, locationId),
					eq(OrganizationLocation.organizationId, organization.id),
				),
			)
		await deleteScopeData(organization.id, locationId, { userId, request })
		await purgeOrganizationSiteCache(organization.id, organization.slug)
		await notifyReservationsContextChanged(organization.id, 'locations')
		// A removed location no longer counts toward a per-location subscription.
		await syncLocationBilling(organization.id)

		return redirectWithToast(`/${organization.slug}/settings/locations`, {
			type: 'success',
			title: 'Location deleted',
			description: 'The restaurant location has been removed.',
		})
	}

	const rawData: Record<string, unknown> = {}
	for (const [key, value] of formData.entries()) {
		rawData[key] = value
	}

	const parsed = LocationInputSchema.safeParse(rawData)
	if (!parsed.success) {
		return {
			error: parsed.error.issues[0]?.message ?? 'Invalid location details.',
		}
	}

	const data = parsed.data

	// A fee table the region would misread is never stored (#244, #421).
	const zoneTableProblem = firstZoneTableProblem(
		parseZonesJson(data.deliveryZones) ?? [],
	)
	if (zoneTableProblem) {
		return { error: zoneTableProblemMessage(zoneTableProblem) }
	}

	// Guest cancel and acceptance: a group whose flag is off is never written.
	const policy = parseOrderPolicyFields(rawData, {
		guestCancel: await isGuestCancelEnabled(organization.id),
		acceptance: await isManualAcceptanceEnabled(organization.id),
	})
	if (!policy.ok) {
		// The form words the code in the reader's language and marks the field.
		return {
			error: policy.error,
			orderPolicyError: { field: policy.field, code: policy.code },
		}
	}

	// Tip choices and the service fee; the fee group is skipped while its flag
	// is off. The currency is the one the order context gives this location.
	const [currentLocation] = await db
		.select({ address: OrganizationLocation.address })
		.from(OrganizationLocation)
		.where(
			and(
				eq(OrganizationLocation.id, locationId),
				eq(OrganizationLocation.organizationId, organization.id),
			),
		)
		.limit(1)
	const checkout = parseCheckoutSettingsFields(rawData, {
		currency:
			organization.dataRegion === 'ksa'
				? 'SAR'
				: getLocationCurrency(data.address ?? currentLocation?.address),
		serviceFeeEnabled: await isServiceFeeEnabled(organization.id),
	})
	if (!checkout.ok) {
		return { error: checkout.error, checkoutIssue: checkout.issue }
	}

	const ordering = parseOrderingSettingsFields(rawData, {
		slotLimits: await buildSlotLimitsContext(organization.id).then(
			(ctx) => ctx.enabled,
		),
		prayerPause: await isPrayerPauseEnabled(organization.id),
	})
	if (!ordering.ok) {
		return { error: ordering.error }
	}

	const siteLocales = parseSiteLocalesConfig(
		organization.siteLocales,
		organization.siteDefaultLocale,
	)
	const checkoutRulesResult = parseCheckoutRulesFields(rawData, {
		currency:
			organization.dataRegion === 'ksa'
				? 'SAR'
				: getLocationCurrency(data.address ?? currentLocation?.address),
		defaultLocale: siteLocales.defaultLocale,
		packagingFeeEnabled: await isPackagingFeeEnabled(organization.id),
	})
	if (!checkoutRulesResult.ok) {
		return { error: checkoutRulesResult.error }
	}

	const orderNumberFormatResult = parseStrictOrderNumberFormat(
		data.orderNumberFormat,
	)
	if (!orderNumberFormatResult.ok) {
		return { error: orderNumberFormatResult.error }
	}

	// Check if another location has this slug
	const [existingWithSlug] = await db
		.select({ id: OrganizationLocation.id })
		.from(OrganizationLocation)
		.where(
			and(
				eq(OrganizationLocation.organizationId, organization.id),
				eq(OrganizationLocation.slug, data.slug),
				ne(OrganizationLocation.id, locationId),
			),
		)
		.limit(1)

	if (existingWithSlug) {
		return { error: 'Another location already uses this URL slug.' }
	}

	// Radius delivery zones are centred on the store: make sure it has real
	// coordinates (missing or 0,0 → geocode server-side; best effort).
	const geocoded = await ensureLocationCoordinates(data.address)

	const updateSet = {
		name: data.name,
		slug: data.slug,
		phone: data.phone || null,
		...(data.email !== undefined ? { email: data.email.trim() || null } : {}),
		timezone: data.timezone,
		taxRate: data.taxRate,
		taxInclusive: data.taxInclusive,
		vatNumber: data.vatNumber,
		isActive: data.isActive,
		isDefault: data.isDefault,
		temporarilyClosed: data.temporarilyClosed ?? false,
		temporarilyClosedUntil:
			data.temporarilyClosed && data.temporarilyClosedUntil
				? new Date(`${data.temporarilyClosedUntil}T00:00:00.000Z`)
				: null,
		address: geocoded.address || null,
		storeHours: data.storeHours || null,
		onlineHours: data.onlineHours || null,
		specialHours: data.specialHours || null,
		prepTime: data.prepTime,
		largeOrderThreshold: data.largeOrderThreshold,
		largeOrderThresholdType: data.largeOrderThresholdType,
		largeOrderExtraPrepTime: data.largeOrderExtraPrepTime,
		fulfillmentOptions: data.fulfillmentOptions || null,
		inHouseTips: data.inHouseTips || null,
		scheduling: data.scheduling || null,
		deliveryConfig: data.deliveryConfig || null,
		deliveryZones: data.deliveryZones || null,
		...(data.courseSettings !== undefined
			? { courseSettings: courseSettingsJson(data.courseSettings) }
			: {}),
		// Alcohol rules are not offered in KSA: the value is never stored there.
		...(data.alcoholOnline !== undefined && organization.dataRegion !== 'ksa'
			? { alcoholOnline: data.alcoholOnline }
			: {}),
		...(data.googleReviewUrl !== undefined
			? { googleReviewUrl: cleanGoogleReviewUrl(data.googleReviewUrl) }
			: {}),
		...(data.orderNumberFormat !== undefined
			? {
					orderNumberFormat: orderNumberFormatResult.value
						? JSON.stringify(orderNumberFormatResult.value)
						: null,
				}
			: {}),
		...policy.patch,
		...checkout.patch,
		...ordering.patch,
		...checkoutRulesResult.patch,
	}

	// Head office can lock a setting (Settings, Locations, Chain defaults). A
	// lock is enforced here, not only by a read-only field: a save that changes
	// a locked setting is refused and nothing is written.
	const lockedChanges = await lockedSettingsChangedByFormSave(
		{
			id: organization.id,
			slug: organization.slug,
			dataRegion: organization.dataRegion || 'us',
		},
		locationId,
		updateSet,
	)
	if (lockedChanges.length > 0) {
		return Response.json(
			{
				error: 'This setting is locked by head office.',
				code: 'setting_locked',
				settings: lockedChanges,
			},
			{ status: 409 },
		)
	}

	const [before] = await db
		.select({
			slug: OrganizationLocation.slug,
			specialHours: OrganizationLocation.specialHours,
			timezone: OrganizationLocation.timezone,
			isActive: OrganizationLocation.isActive,
			storeHours: OrganizationLocation.storeHours,
			onlineHours: OrganizationLocation.onlineHours,
		})
		.from(OrganizationLocation)
		.where(
			and(
				eq(OrganizationLocation.id, locationId),
				eq(OrganizationLocation.organizationId, organization.id),
			),
		)
		.limit(1)

	await db.transaction(async (tx) => {
		if (data.isDefault) {
			await tx
				.update(OrganizationLocation)
				.set({ isDefault: false })
				.where(eq(OrganizationLocation.organizationId, organization.id))
		}

		await tx
			.update(OrganizationLocation)
			.set(updateSet)
			.where(
				and(
					eq(OrganizationLocation.id, locationId),
					eq(OrganizationLocation.organizationId, organization.id),
				),
			)
	})

	// Scheduled online hours this edit took away at short notice (#405): the
	// next 36 hours the old hours had open and the new ones do not, kept as
	// closures so the uptime report shows them as lost time, not as hours the
	// location was never meant to be open.
	if (before) {
		const asHours = (value: {
			timezone: string | null
			isActive: boolean
			storeHours: string | null
			onlineHours: string | null
			specialHours: string | null
		}) => ({
			timeZone: value.timezone || 'UTC',
			isActive: value.isActive,
			storeHours: parseHoursJson(value.storeHours),
			onlineHours: parseHoursJson(value.onlineHours),
			specialHours: parseHoursJson(value.specialHours),
		})
		const windows = planHoursClosures({
			before: asHours(before),
			after: asHours({
				timezone: updateSet.timezone,
				isActive: updateSet.isActive,
				storeHours: updateSet.storeHours,
				onlineHours: updateSet.onlineHours,
				specialHours: updateSet.specialHours,
			}),
			now: Date.now(),
		})
		await recordClosures({
			organizationId: organization.id,
			locationId,
			windows,
			startedBy: userId,
		})
	}

	// #137: the location's website page moved; keep its old address working.
	if (before && before.slug !== data.slug) {
		await addLocationPageRedirect(organization.id, before.slug, data.slug)
	}

	await purgeOrganizationSiteCache(organization.id, organization.slug)
	await notifyReservationsContextChanged(organization.id, 'locations')
	// Switching a location on or off changes what a per-location subscription
	// bills (#128).
	await syncLocationBilling(organization.id)
	await enqueueGbpPush({
		organizationId: organization.id,
		organizationLocationId: locationId,
		actorId: userId,
	})
	if (
		(before?.specialHours ?? null) !== (updateSet.specialHours ?? null) &&
		(await isStoreSettingsEnabled(organization.id))
	) {
		await safeEnqueueMenuSync(organization.id, {
			kind: 'holiday_hours',
			entityType: 'all',
			locationIds: [locationId],
			immediate: true,
		})
	}

	return redirectWithToast(`/${organization.slug}/settings/locations`, {
		type: 'success',
		title: 'Location updated',
		description: 'Restaurant location details have been saved.',
	})
}

/** Hours are stored as JSON text; a value that does not parse reads as not set. */
function parseHoursJson(value: string | null): unknown {
	if (!value) return undefined
	try {
		return JSON.parse(value) as unknown
	} catch {
		return undefined
	}
}

export default function EditLocationRoute() {
	const {
		organization,
		location,
		reservationsEnabled,
		allLocations,
		orderPolicies,
		checkoutSettings,
		orderingSettings,
		checkoutRules,
		policy,
		website,
		gbpSyncEnabled,
	} = useLoaderData<typeof loader>()
	const [searchParams, setSearchParams] = useSearchParams()
	const activeSection =
		gbpSyncEnabled && searchParams.get('tab') === 'google'
			? 'google'
			: 'details'
	const deleteFetcher = useFetcher<{
		error?: string
		futureReservations?: number
	}>()
	const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
	const [copyOverridesOpen, setCopyOverridesOpen] = useState(false)
	const canCopyMenuOverrides = allLocations.length > 1 && location.id

	const handleConfirmDelete = () => {
		setConfirmDeleteOpen(false)
		void deleteFetcher.submit({ intent: 'delete-location' }, { method: 'POST' })
	}

	return (
		<div className="flex flex-col gap-6">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex items-center gap-3">
					<Button
						variant="outline"
						size="icon"
						render={<Link to={`/${organization.slug}/settings/locations`} />}
					>
						<Icon name="arrow-left" className="size-4" />
						<span className="sr-only">
							<Trans>Back</Trans>
						</span>
					</Button>
					<div>
						<h2 className="text-xl tracking-tight">
							<Trans>Edit Location</Trans>
						</h2>
						<p className="text-muted-foreground text-sm">
							<Trans>
								Update location details, hours, and fulfillment preferences.
							</Trans>
						</p>
					</div>
				</div>
				<Button
					type="button"
					variant="destructive"
					size="sm"
					data-testid="delete-location-button"
					disabled={deleteFetcher.state !== 'idle'}
					onClick={() => setConfirmDeleteOpen(true)}
				>
					<Icon name="trash-2" className="size-4" />
					<Trans>Delete Location</Trans>
				</Button>
			</div>

			{gbpSyncEnabled && location.id ? (
				<div className="flex items-center gap-2 border-b pb-2" role="tablist">
					<Button
						type="button"
						role="tab"
						aria-selected={activeSection === 'details'}
						variant={activeSection === 'details' ? 'secondary' : 'ghost'}
						size="sm"
						onClick={() => {
							const next = new URLSearchParams(searchParams)
							next.delete('tab')
							setSearchParams(next, { replace: true })
						}}
					>
						<Trans>Settings</Trans>
					</Button>
					<Button
						type="button"
						role="tab"
						aria-selected={activeSection === 'google'}
						variant={activeSection === 'google' ? 'secondary' : 'ghost'}
						size="sm"
						data-testid="location-google-tab"
						onClick={() => {
							const next = new URLSearchParams(searchParams)
							next.set('tab', 'google')
							setSearchParams(next, { replace: true })
						}}
					>
						<Trans>Google</Trans>
					</Button>
				</div>
			) : null}

			{deleteFetcher.data?.error ? (
				<div
					role="alert"
					data-testid="location-delete-error"
					className="bg-destructive/10 border-destructive/20 text-destructive rounded-md border p-3 text-sm"
				>
					{deleteFetcher.data.error}
				</div>
			) : null}

			{activeSection === 'google' && location.id ? (
				<GoogleListingTab
					orgSlug={organization.slug}
					locationId={location.id}
				/>
			) : (
				<>
					{reservationsEnabled ? (
						<Card data-testid="location-reservations-card">
							<CardHeader className="flex flex-row flex-wrap items-center justify-between gap-4">
								<div>
									<CardTitle className="flex items-center gap-2 text-base">
										<Icon name="calendar" className="size-4" />
										<Trans>Reservations</Trans>
									</CardTitle>
									<CardDescription>
										<Trans>
											Configure dining areas, floor plan tables, service
											periods, turn times, and online booking rules for this
											location.
										</Trans>
									</CardDescription>
								</div>
								<Button
									variant="outline"
									size="sm"
									data-testid="location-reservations-settings-link"
									render={
										<Link
											to={`/${organization.slug}/reservations/settings?location=${encodeURIComponent(location.id ?? '')}`}
										/>
									}
								>
									<Icon name="settings" className="size-4" />
									<Trans>Manage reservations settings</Trans>
								</Button>
							</CardHeader>
							<CardContent className="text-muted-foreground">
								<p className="text-xs">
									<Trans>
										Location time zone is used to compute reservation seating
										slots. Changing the time zone will prompt you to re-derive
										future reservation times in Reservations Settings.
									</Trans>{' '}
									({location.timezone ?? 'America/New_York'})
								</p>
							</CardContent>
						</Card>
					) : null}

					{canCopyMenuOverrides ? (
						<Card>
							<CardHeader className="flex flex-row flex-wrap items-center justify-between gap-4">
								<div>
									<CardTitle className="text-base">
										<Trans>Menu location overrides</Trans>
									</CardTitle>
									<CardDescription>
										<Trans>
											Copy this location&apos;s menu prices and availability
											overrides to another location.
										</Trans>
									</CardDescription>
								</div>
								<Button
									type="button"
									variant="outline"
									onClick={() => setCopyOverridesOpen(true)}
								>
									<Icon name="copy" className="size-4" />
									<Trans>Copy overrides</Trans>
								</Button>
							</CardHeader>
							<CopyLocationOverridesDialog
								orgSlug={organization.slug}
								open={copyOverridesOpen}
								onOpenChange={setCopyOverridesOpen}
								sourceLocationId={location.id!}
								locations={allLocations}
							/>
						</Card>
					) : null}

					{location.id ? (
						<LocationOrderAlertsCard
							orgSlug={organization.slug}
							locationId={location.id}
						/>
					) : null}

					{location.id ? (
						<LocationUnstartedCallCard
							orgSlug={organization.slug}
							locationId={location.id}
						/>
					) : null}

					{location.id ? (
						<LocationSeasonCard
							orgSlug={organization.slug}
							locationId={location.id}
						/>
					) : null}

					{location.id ? (
						<LocationCateringCard
							orgSlug={organization.slug}
							locationId={location.id}
							currency={checkoutRules?.currency ?? 'USD'}
						/>
					) : null}

					{location.id ? (
						<LocationWebsiteCard
							orgSlug={organization.slug}
							locationId={location.id}
							locationSlug={location.slug}
							website={website}
						/>
					) : null}

					<LocationForm
						orgSlug={organization.slug}
						siteLocalesRaw={organization.siteLocales}
						siteDefaultLocaleRaw={organization.siteDefaultLocale}
						isEditing={true}
						initialData={location}
						orderPolicies={orderPolicies}
						checkoutSettings={checkoutSettings}
						orderingSettings={orderingSettings}
						checkoutRules={checkoutRules}
						policy={policy}
						ksa={organization.dataRegion === 'ksa'}
					/>
				</>
			)}

			<AlertDialog
				open={confirmDeleteOpen}
				onOpenChange={(open) => {
					if (!open) setConfirmDeleteOpen(false)
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>
							<Trans>Delete restaurant location?</Trans>
						</AlertDialogTitle>
						{(() => {
							const locationName = location.name
							return (
								<AlertDialogDescription>
									<Trans>
										Are you sure you want to delete &quot;{locationName}
										&quot;? This action cannot be undone and will remove
										operating hours and delivery zones.
									</Trans>
								</AlertDialogDescription>
							)
						})()}
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>
							<Trans>Cancel</Trans>
						</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							data-testid="confirm-delete-location-button"
							onClick={handleConfirmDelete}
						>
							<Trans>Confirm Delete</Trans>
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	)
}
