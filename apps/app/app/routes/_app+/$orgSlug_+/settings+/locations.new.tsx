import { Trans } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { requireUserId } from '@repo/auth'
import { courseSettingsJson } from '@repo/common/kitchen-ticket'
import { formatMinor } from '@repo/common/money-format'
import { parseStrictOrderNumberFormat } from '@repo/common/pos-orders'
import { redirectWithToast } from '@repo/common/toast'
import { and, count, db, eq, OrganizationLocation } from '@repo/database'
import { Button } from '@repo/ui/button'
import { Icon } from '@repo/ui/icon'
import {
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
	Link,
	useLoaderData,
} from 'react-router'
import { z } from 'zod'
import { LocationForm } from '#app/components/locations/location-form.tsx'
import { loadLocationPricePreview } from '#app/utils/billing/location-price.server.ts'
import { applyChainDefaultsToNewLocation } from '#app/utils/location/chain-defaults.server.ts'
import {
	firstZoneTableProblem,
	parseZonesJson,
	zoneTableProblemMessage,
} from '#app/utils/location/delivery-zones.ts'
import { ensureLocationCoordinates } from '#app/utils/location/geocoder.server.ts'
import { locationTaxInputFields } from '#app/utils/location/tax-settings.ts'
import {
	defaultPrayerPauseForm,
	defaultSlotLimitForm,
	defaultOnlineOrderingForm,
	parseOrderingSettingsFields,
} from '#app/utils/orders/ordering-settings.ts'
import { isPrayerPauseEnabled } from '#app/utils/orders/prayer-pause.server.ts'
import { buildSlotLimitsContext } from '#app/utils/orders/slot-limits.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	requireUserWithOrganizationPermission,
	ORG_PERMISSIONS,
} from '#app/utils/organization/permissions.server.ts'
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
	timezone: z.string().default('America/New_York'),
	taxRate: z.coerce.number().min(0).default(0),
	...locationTaxInputFields,
	isActive: z.preprocess((val) => val === 'true' || val === true, z.boolean()),
	isDefault: z.preprocess((val) => val === 'true' || val === true, z.boolean()),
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
		billingModel: true,
		stripeSubscriptionId: true,
	})

	await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)

	// The price change, shown before the location is saved (#128): only for a
	// subscription priced per location. A location is free until it goes live.
	const pricePreview = await loadLocationPricePreview(organization)

	const [countResult] = await db
		.select({ total: count() })
		.from(OrganizationLocation)
		.where(eq(OrganizationLocation.organizationId, organization.id))

	const isFirstLocation = (countResult?.total ?? 0) === 0

	const [slotLimitsFlag, prayerPauseFlag] = await Promise.all([
		buildSlotLimitsContext(organization.id).then((ctx) => ctx.enabled),
		isPrayerPauseEnabled(organization.id),
	])

	return {
		organization,
		pricePreview,
		isFirstLocation,
		orderingSettings: {
			slotLimitsEnabled: slotLimitsFlag,
			prayerPauseEnabled: prayerPauseFlag,
			initial: {
				online: defaultOnlineOrderingForm(),
				slot: defaultSlotLimitForm(),
				prep: [],
				prayer: defaultPrayerPauseForm(),
			},
		},
	}
}

export async function action({ request, params }: ActionFunctionArgs) {
	await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
		dataRegion: true,
	})

	await requireUserWithOrganizationPermission(
		request,
		organization.id,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)

	const formData = await request.formData()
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

	// Check unique slug within organization
	const [existing] = await db
		.select({ id: OrganizationLocation.id })
		.from(OrganizationLocation)
		.where(
			and(
				eq(OrganizationLocation.organizationId, organization.id),
				eq(OrganizationLocation.slug, data.slug),
			),
		)
		.limit(1)

	if (existing) {
		return { error: 'A location with this URL slug already exists.' }
	}

	// Radius delivery zones are centred on the store: make sure it has real
	// coordinates (missing or 0,0 → geocode server-side; best effort).
	const geocoded = await ensureLocationCoordinates(data.address)

	const [slotLimitsFlag, prayerPauseFlag] = await Promise.all([
		buildSlotLimitsContext(organization.id).then((ctx) => ctx.enabled),
		isPrayerPauseEnabled(organization.id),
	])
	const ordering = parseOrderingSettingsFields(rawData, {
		slotLimits: slotLimitsFlag,
		prayerPause: prayerPauseFlag,
	})
	if (!ordering.ok) {
		return { error: ordering.error }
	}

	const orderNumberFormatResult = parseStrictOrderNumberFormat(
		data.orderNumberFormat,
	)
	if (!orderNumberFormatResult.ok) {
		return { error: orderNumberFormatResult.error }
	}

	const newLocationId = await db.transaction(async (tx) => {
		if (data.isDefault) {
			await tx
				.update(OrganizationLocation)
				.set({ isDefault: false })
				.where(eq(OrganizationLocation.organizationId, organization.id))
		}

		const [created] = await tx
			.insert(OrganizationLocation)
			.values({
				organizationId: organization.id,
				name: data.name,
				slug: data.slug,
				phone: data.phone || null,
				timezone: data.timezone,
				taxRate: data.taxRate,
				taxInclusive: data.taxInclusive,
				vatNumber: data.vatNumber,
				isActive: data.isActive,
				isDefault: data.isDefault,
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
				...(data.orderNumberFormat !== undefined
					? {
							orderNumberFormat: orderNumberFormatResult.value
								? JSON.stringify(orderNumberFormatResult.value)
								: null,
						}
					: {}),
				...ordering.patch,
			})
			.returning({ id: OrganizationLocation.id })

		return created?.id
	})

	if (!newLocationId) {
		return { error: 'Failed to create location.' }
	}

	// A new location starts on the chain defaults (#417).
	await applyChainDefaultsToNewLocation(
		{
			id: organization.id,
			slug: organization.slug,
			dataRegion: organization.dataRegion || 'us',
		},
		newLocationId,
	)

	await purgeOrganizationSiteCache(organization.id, organization.slug)

	return redirectWithToast(
		`/${organization.slug}/settings/integrations?locationId=${encodeURIComponent(newLocationId)}`,
		{
			type: 'success',
			title: 'Location created',
			description:
				'New restaurant location has been configured successfully. Connect POS and delivery for this location below.',
		},
	)
}

export default function NewLocationRoute() {
	const { organization, isFirstLocation, orderingSettings, pricePreview } =
		useLoaderData<typeof loader>()
	const { i18n } = useLingui()
	const billedNow = pricePreview?.billed ?? 0
	const billedAfter = billedNow + 1
	const extraPerMonth =
		pricePreview &&
		pricePreview.unitAmountMinor !== null &&
		pricePreview.currency
			? formatMinor(
					pricePreview.unitAmountMinor,
					pricePreview.currency,
					i18n.locale,
				)
			: null

	return (
		<div className="flex flex-col gap-6">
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
						<Trans>Add Location</Trans>
					</h2>
					<p className="text-muted-foreground text-sm">
						<Trans>
							Configure your new restaurant location details, operating hours,
							and delivery settings.
						</Trans>
					</p>
				</div>
			</div>

			{pricePreview ? (
				<div
					className="border-border bg-muted/40 rounded-lg border px-4 py-3 text-sm"
					data-testid="location-price-preview"
				>
					<p className="font-medium">
						<Trans>This location is free until it goes live.</Trans>
					</p>
					<p className="text-muted-foreground">
						{extraPerMonth ? (
							<Trans>
								When it does, your subscription goes from {billedNow} to{' '}
								{billedAfter} billed locations: {extraPerMonth} more per month,
								prorated by the payment provider.
							</Trans>
						) : (
							<Trans>
								When it does, your subscription goes from {billedNow} to{' '}
								{billedAfter} billed locations, prorated by the payment
								provider.
							</Trans>
						)}
					</p>
				</div>
			) : null}

			<LocationForm
				orgSlug={organization.slug}
				siteLocalesRaw={organization.siteLocales}
				siteDefaultLocaleRaw={organization.siteDefaultLocale}
				isEditing={false}
				initialData={{
					name: '',
					slug: '',
					isDefault: isFirstLocation,
					isActive: true,
				}}
				orderingSettings={orderingSettings}
			/>
		</div>
	)
}
