import { sitePopupInputSchema } from '@repo/common/site-popup'
import { db, eq, SitePopup } from '@repo/database'
import { describe, expect, it, vi } from 'vitest'
import { createTestOrganization, createTestUser } from '#tests/test-utils.ts'
import {
	deletePopup,
	listPopups,
	loadPublicPopups,
	savePopup,
	safePopupButtonUrl,
	setPopupStatus,
} from './popups.server.ts'

vi.mock('#app/utils/website/website-flags.ts', () => ({
	isWebsiteFlagOn: vi.fn().mockResolvedValue(true),
}))

describe('popups.server', () => {
	it('creates, updates, publishes, lists, and deletes a popup', async () => {
		const user = await createTestUser()
		const organization = await createTestOrganization(user.id)

		const values = sitePopupInputSchema.parse({
			name: 'Spring offer',
			title: JSON.stringify({ en: 'Welcome!', ar: 'مرحبا!' }),
			body: JSON.stringify({ en: 'Join our list.', ar: 'انضم إلينا.' }),
			buttonLabel: JSON.stringify({ en: 'Learn more', ar: 'اعرف المزيد' }),
			buttonUrl: '/about',
			trigger: 'delay',
			triggerValue: 5,
			frequency: 'day',
			pages: ['home'],
			captureContact: 'none',
			consentText: '',
		})

		const created = await savePopup({
			userId: user.id,
			organization: {
				id: organization.id,
				dataRegion: organization.dataRegion,
			},
			popupId: null,
			values,
		})
		expect(created.ok).toBe(true)
		if (!created.ok) return

		// Draft popups do not appear in the public payload.
		expect(
			await loadPublicPopups({
				organization: {
					id: organization.id,
					dataRegion: organization.dataRegion,
				},
				locale: 'en',
				defaultLocale: 'en',
			}),
		).toEqual([])

		const published = await setPopupStatus({
			organization: {
				id: organization.id,
				dataRegion: organization.dataRegion,
			},
			popupId: created.id,
			status: 'published',
		})
		expect(published).toEqual({ ok: true })

		const pubEn = await loadPublicPopups({
			organization: {
				id: organization.id,
				dataRegion: organization.dataRegion,
			},
			locale: 'en',
			defaultLocale: 'en',
		})
		expect(pubEn).toHaveLength(1)
		expect(pubEn[0]).toMatchObject({
			id: created.id,
			title: 'Welcome!',
			body: 'Join our list.',
			buttonUrl: '/about',
			pages: ['home'],
		})

		const pubAr = await loadPublicPopups({
			organization: {
				id: organization.id,
				dataRegion: organization.dataRegion,
			},
			locale: 'ar',
			defaultLocale: 'en',
		})
		expect(pubAr[0]?.title).toBe('مرحبا!')

		const all = await listPopups(organization.id)
		expect(all).toHaveLength(1)

		await deletePopup(organization.id, created.id)
		const remaining = await db
			.select()
			.from(SitePopup)
			.where(eq(SitePopup.organizationId, organization.id))
		expect(remaining).toHaveLength(0)
	})

	it('drops unsafe button URLs', () => {
		expect(safePopupButtonUrl('/about')).toBe('/about')
		expect(safePopupButtonUrl('https://example.com/offer')).toBe(
			'https://example.com/offer',
		)
		expect(safePopupButtonUrl('javascript:alert(1)')).toBeNull()
		expect(safePopupButtonUrl('//evil.com')).toBeNull()
	})
})
