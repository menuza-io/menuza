import { parseLocalizedString, pickLocalized } from '@repo/common/site-locales'
import {
	COUPON_NOT_VALID_ONLINE,
	type PublicSitePopup,
	type SitePopupInput,
} from '@repo/common/site-popup'
import { and, db, eq, Organization, SitePopup } from '@repo/database'
import { isWebsiteFlagOn } from '#app/utils/website/website-flags.ts'

export const WEBSITE_POPUPS_FLAG = 'website.popups'

/** Popups are behind `website.popups` (default off). */
export function popupsEnabled(organizationId: string) {
	return isWebsiteFlagOn(organizationId, WEBSITE_POPUPS_FLAG)
}

export const MAX_POPUPS_PER_ORG = 50

export type UsageReader = (
	organization: { id: string; dataRegion: string | null },
	discountIds: string[],
) => Promise<Record<string, number> | null>

export type PopupSaveResult =
	| { ok: true; id: string }
	| {
			ok: false
			error:
				| typeof COUPON_NOT_VALID_ONLINE
				| 'coupon_not_allowed'
				| 'limit_reached'
				| 'not_found'
	  }

/**
 * Creates or updates a popup.
 */
export async function savePopup(input: {
	userId: string
	organization: { id: string; dataRegion: string | null }
	popupId: string | null
	values: SitePopupInput
	now?: Date
	readUses?: UsageReader
}): Promise<PopupSaveResult> {
	const { values, organization } = input
	if (input.popupId) {
		const [row] = await db
			.select({ discountId: SitePopup.discountId })
			.from(SitePopup)
			.where(
				and(
					eq(SitePopup.id, input.popupId),
					eq(SitePopup.organizationId, organization.id),
				),
			)
			.limit(1)
		if (!row) return { ok: false, error: 'not_found' }
	} else {
		const count = await db
			.select({ id: SitePopup.id })
			.from(SitePopup)
			.where(eq(SitePopup.organizationId, organization.id))
		if (count.length >= MAX_POPUPS_PER_ORG) {
			return { ok: false, error: 'limit_reached' }
		}
	}
	if (values.discountId) {
		return { ok: false, error: 'coupon_not_allowed' }
	}
	const row = {
		name: values.name,
		title: values.title,
		body: values.body,
		buttonLabel: values.buttonLabel,
		buttonUrl: values.buttonUrl,
		imageUrl: values.imageUrl,
		discountId: null,
		trigger: values.trigger,
		triggerValue: values.triggerValue,
		frequency: values.frequency,
		pages: JSON.stringify(values.pages),
		startsAt: values.startsAt ? new Date(values.startsAt) : null,
		endsAt: values.endsAt ? new Date(values.endsAt) : null,
		captureContact: values.captureContact,
		consentText: values.consentText,
	}
	if (input.popupId) {
		await db
			.update(SitePopup)
			.set(row)
			.where(
				and(
					eq(SitePopup.id, input.popupId),
					eq(SitePopup.organizationId, organization.id),
				),
			)
		return { ok: true, id: input.popupId }
	}
	const [created] = await db
		.insert(SitePopup)
		.values({
			...row,
			organizationId: organization.id,
			createdById: input.userId,
		})
		.returning({ id: SitePopup.id })
	return { ok: true, id: created!.id }
}

export async function setPopupStatus(input: {
	organization: { id: string; dataRegion: string | null }
	popupId: string
	status: 'draft' | 'published'
	now?: Date
	readUses?: UsageReader
}): Promise<
	| { ok: true }
	| { ok: false; error: typeof COUPON_NOT_VALID_ONLINE | 'not_found' }
> {
	const [popup] = await db
		.select({ id: SitePopup.id, discountId: SitePopup.discountId })
		.from(SitePopup)
		.where(
			and(
				eq(SitePopup.id, input.popupId),
				eq(SitePopup.organizationId, input.organization.id),
			),
		)
		.limit(1)
	if (!popup) return { ok: false, error: 'not_found' }
	await db
		.update(SitePopup)
		.set({
			status: input.status,
			publishedAt:
				input.status === 'published' ? (input.now ?? new Date()) : null,
		})
		.where(eq(SitePopup.id, popup.id))
	return { ok: true }
}

export async function deletePopup(organizationId: string, popupId: string) {
	await db
		.delete(SitePopup)
		.where(
			and(
				eq(SitePopup.id, popupId),
				eq(SitePopup.organizationId, organizationId),
			),
		)
}

function parsePages(raw: string): PublicSitePopup['pages'] {
	try {
		const parsed: unknown = JSON.parse(raw)
		if (Array.isArray(parsed)) {
			const pages = parsed.filter(
				(page): page is PublicSitePopup['pages'][number] =>
					page === 'all' ||
					page === 'home' ||
					page === 'menu' ||
					page === 'other',
			)
			if (pages.length > 0) return pages
		}
	} catch {
		/* falls through */
	}
	return ['all']
}

/** A path on this site, or an https URL; anything else (javascript:, data:) is dropped. */
export function safePopupButtonUrl(url: string | null): string | null {
	if (!url) return null
	const trimmed = url.trim()
	if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed
	try {
		return new URL(trimmed).protocol === 'https:' ? trimmed : null
	} catch {
		return null
	}
}

/**
 * The published popups for the public site (#132), already localized.
 */
export async function loadPublicPopups(input: {
	organization: { id: string; dataRegion: string | null }
	locale: string
	defaultLocale: string
	now?: Date
	readUses?: UsageReader
}): Promise<PublicSitePopup[]> {
	if (!(await popupsEnabled(input.organization.id))) return []
	const rows = await db
		.select()
		.from(SitePopup)
		.where(
			and(
				eq(SitePopup.organizationId, input.organization.id),
				eq(SitePopup.status, 'published'),
			),
		)
	if (rows.length === 0) return []
	const text = (value: string) =>
		pickLocalized(
			parseLocalizedString(value, input.defaultLocale),
			input.locale,
			input.defaultLocale,
		)
	const popups: PublicSitePopup[] = []
	for (const row of rows) {
		popups.push({
			id: row.id,
			title: text(row.title),
			body: text(row.body),
			buttonLabel: text(row.buttonLabel),
			buttonUrl: safePopupButtonUrl(row.buttonUrl),
			imageUrl: row.imageUrl,
			couponCode: null,
			trigger: row.trigger,
			triggerValue: row.triggerValue,
			frequency: row.frequency,
			pages: parsePages(row.pages),
			startsAt: row.startsAt?.toISOString() ?? null,
			endsAt: row.endsAt?.toISOString() ?? null,
			captureContact: row.captureContact,
			consentText: text(row.consentText),
		})
	}
	return popups
}

/** Every popup of the organization, for the Popups list. */
export async function listPopups(organizationId: string) {
	return db
		.select()
		.from(SitePopup)
		.where(eq(SitePopup.organizationId, organizationId))
		.orderBy(SitePopup.createdAt)
}

export async function loadOrganizationRegion(organizationId: string) {
	const [org] = await db
		.select({ id: Organization.id, dataRegion: Organization.dataRegion })
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	return org ?? null
}
