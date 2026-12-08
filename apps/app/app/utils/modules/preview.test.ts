import { db, eq, Organization, OrganizationMenuItem } from '@repo/database'
import { beforeEach, describe, expect, it } from 'vitest'
import { createTestOrganization, createTestUser } from '#tests/test-utils.ts'
import {
	clearPreviewCache,
	getPreview,
	loadPreviewSource,
	previewVersion,
} from './preview.server.ts'
import {
	claimForPreview,
	escapeXml,
	isNeutralPreview,
	MODULE_PREVIEW_KIND,
	PREVIEW_CLAIMS,
	PREVIEW_KINDS,
	renderPreviewSvg,
	SAMPLE_NAMES,
	type PreviewInput,
} from './preview.ts'

const COLORS: PreviewInput['colors'] = {
	background: '#FFF8F0',
	card: '#FFFFFF',
	foreground: '#2B1B12',
	mutedForeground: '#7A6A5E',
	primary: '#B3261E',
	primaryForeground: '#FFFFFF',
	border: '#E8DDD0',
}

const branded: Omit<PreviewInput, 'kind'> = {
	locale: 'en',
	organizationName: 'Casa Bella',
	logoDataUri: 'data:image/png;base64,iVBORw0KGgo=',
	dishes: ['Margherita', 'Tiramisu', 'Lemon spritz'],
	colors: COLORS,
}

describe('branded previews (#326)', () => {
	it('draws the restaurant’s own logo, colours, name and dishes', () => {
		const svg = renderPreviewSvg({ ...branded, kind: 'app_home' })
		expect(svg).toContain('data-variant="branded"')
		expect(svg).toContain('Casa Bella')
		expect(svg).toContain('data:image/png;base64,iVBORw0KGgo=')
		expect(svg).toContain('#B3261E')
		expect(svg).toContain('Margherita')
		expect(svg).toContain('Tiramisu')
	})

	it('renders every preview kind, each with the brand, and each module has one', () => {
		for (const kind of PREVIEW_KINDS) {
			const svg = renderPreviewSvg({ ...branded, kind })
			expect(svg.startsWith('<svg')).toBe(true)
			expect(svg.endsWith('</svg>')).toBe(true)
			expect(svg).toContain(`data-kind="${kind}"`)
			// The theme's own background, the logo and the name are on every one.
			expect(svg).toContain('#FFF8F0')
			expect(svg).toContain('data:image/png;base64,iVBORw0KGgo=')
			expect(svg).toContain('Casa Bella')
		}
		for (const key of Object.keys(MODULE_PREVIEW_KIND)) {
			expect(PREVIEW_KINDS).toContain(
				MODULE_PREVIEW_KIND[key as keyof typeof MODULE_PREVIEW_KIND],
			)
		}
	})

	it('falls back to the neutral illustration with no logo and no menu yet', () => {
		expect(isNeutralPreview({ logoDataUri: null, dishes: [] })).toBe(true)
		expect(isNeutralPreview({ logoDataUri: null, dishes: ['x'] })).toBe(false)
		const svg = renderPreviewSvg({
			...branded,
			kind: 'loyalty_wallet',
			logoDataUri: null,
			dishes: [],
			organizationName: 'Secret Name',
		})
		expect(svg).toContain('data-variant="neutral"')
		expect(svg).not.toContain('Secret Name')
		expect(svg).not.toContain('#B3261E')
		expect(svg).toContain('Your restaurant')
	})

	it('uses a neutral palette when the stored colours are not plain hex', () => {
		const svg = renderPreviewSvg({
			...branded,
			kind: 'coupon',
			colors: { ...COLORS, primary: 'oklch(0.5 0.2 20)' },
		})
		expect(svg).not.toContain('oklch')
	})

	it('escapes whatever the restaurant typed', () => {
		const svg = renderPreviewSvg({
			...branded,
			kind: 'campaign_email',
			organizationName: '<script>alert(1)</script> & "co"',
			dishes: ['<b>x</b>', 'a', 'b'],
		})
		expect(svg).not.toContain('<script>')
		expect(svg).not.toContain('<b>')
		expect(svg).toContain('&lt;script&gt;')
		expect(escapeXml(`<>&"'`)).toBe('&lt;&gt;&amp;&quot;&apos;')
	})

	it('shows only sample names, never a guest', () => {
		for (const kind of PREVIEW_KINDS) {
			const svg = renderPreviewSvg({ ...branded, kind })
			// Every capitalised first name that appears is one of the samples.
			const people = (
				svg.match(/>(Alex|Sam|Jo|Maria|John|Ahmed|Sara)\b/g) ?? []
			).map((m) => m.slice(1))
			for (const person of people) {
				expect(SAMPLE_NAMES as readonly string[]).toContain(person)
			}
			expect(svg).not.toMatch(/@[a-z]+\.[a-z]+/i)
			expect(svg).not.toMatch(/\+?\d{3}[ -]?\d{3}[ -]?\d{4}/)
		}
	})

	it('draws right to left in Arabic', () => {
		const svg = renderPreviewSvg({ ...branded, kind: 'booking', locale: 'ar' })
		expect(svg).toContain('direction="rtl"')
		expect(svg).toContain('تم تأكيد الحجز')
	})

	it('approved claims carry a source and no number', () => {
		expect(PREVIEW_CLAIMS.length).toBeGreaterThan(0)
		for (const claim of PREVIEW_CLAIMS) {
			expect(claim.source.trim().length).toBeGreaterThan(0)
			expect(claim.text).not.toMatch(/\d/)
			expect(claimForPreview(claim.kind)).toBe(claim)
		}
		expect(claimForPreview('stock')).toBeNull()
	})
})

describe('preview source, version and cache (#326)', () => {
	beforeEach(() => clearPreviewCache())

	async function org(
		options: { theme?: string | null; dishes?: string[] } = {},
	) {
		const owner = await createTestUser()
		const organization = await createTestOrganization(owner.id, 'admin')
		await db
			.update(Organization)
			.set({ name: 'Casa Bella', siteTheme: options.theme ?? null })
			.where(eq(Organization.id, organization.id))
		let position = 0
		for (const dish of options.dishes ?? []) {
			await db.insert(OrganizationMenuItem).values({
				organizationId: organization.id,
				displayName: dish,
				position: position++,
			})
		}
		return organization
	}

	it('builds from the organization’s own name, theme and first dishes', async () => {
		const organization = await org({ dishes: ['Margherita', 'Tiramisu'] })
		const source = await loadPreviewSource(organization.id)
		expect(source).toMatchObject({
			organizationName: 'Casa Bella',
			dishes: ['Margherita', 'Tiramisu'],
		})
		expect(source!.colors.primary).toMatch(/^#[0-9a-f]{6}$/i)
	})

	it('renders with the logo it can read and the dishes of the menu', async () => {
		const organization = await org({ dishes: ['Margherita'] })
		await db
			.update(Organization)
			.set({ siteIconKey: 'logo.png' })
			.where(eq(Organization.id, organization.id))
		const preview = await getPreview({
			organizationId: organization.id,
			kind: 'app_home',
			locale: 'en',
			fetchLogo: async () => 'data:image/png;base64,AAAA',
		})
		expect(preview!.svg).toContain('data:image/png;base64,AAAA')
		expect(preview!.svg).toContain('Margherita')
		expect(preview!.svg).toContain('data-variant="branded"')
	})

	it('a logo that cannot be read leaves a monogram, not a broken image', async () => {
		const organization = await org({ dishes: ['Margherita'] })
		await db
			.update(Organization)
			.set({ siteIconKey: 'gone.png' })
			.where(eq(Organization.id, organization.id))
		const preview = await getPreview({
			organizationId: organization.id,
			kind: 'app_home',
			locale: 'en',
			fetchLogo: async () => null,
		})
		expect(preview!.svg).not.toContain('<image')
		expect(preview!.svg).toContain('>C<')
	})

	it('an organization with no branding gets the neutral version', async () => {
		const organization = await org()
		const preview = await getPreview({
			organizationId: organization.id,
			kind: 'loyalty_wallet',
			locale: 'en',
			fetchLogo: async () => null,
		})
		expect(preview!.svg).toContain('data-variant="neutral"')
		expect(preview!.svg).not.toContain('Casa Bella')
	})

	it('caches per organization and version, and refreshes when branding changes', async () => {
		const organization = await org({ dishes: ['Margherita'] })
		const args = {
			organizationId: organization.id,
			kind: 'app_home' as const,
			locale: 'en' as const,
			fetchLogo: async () => null,
		}
		const first = await getPreview(args)
		const second = await getPreview(args)
		expect(first!.cached).toBe(false)
		expect(second!.cached).toBe(true)
		expect(second!.svg).toBe(first!.svg)
		expect(second!.version).toBe(first!.version)

		// A new name, theme, logo or dish is a new version, rendered fresh.
		await db
			.update(Organization)
			.set({ name: 'Casa Nuova' })
			.where(eq(Organization.id, organization.id))
		const renamed = await getPreview(args)
		expect(renamed!.version).not.toBe(first!.version)
		expect(renamed!.cached).toBe(false)
		expect(renamed!.svg).toContain('Casa Nuova')

		await db
			.update(Organization)
			.set({ siteTheme: JSON.stringify({ preset: 'changed' }) })
			.where(eq(Organization.id, organization.id))
		const retheme = await getPreview(args)
		expect(retheme!.version).not.toBe(renamed!.version)

		await db.insert(OrganizationMenuItem).values({
			organizationId: organization.id,
			displayName: 'Tiramisu',
			position: 5,
		})
		const redish = await getPreview(args)
		expect(redish!.version).not.toBe(retheme!.version)
		expect(redish!.svg).toContain('Tiramisu')
	})

	it('the version also depends on the kind and the language', async () => {
		const organization = await org({ dishes: ['Margherita'] })
		const source = (await loadPreviewSource(organization.id))!
		const a = await previewVersion(source, 'app_home', 'en')
		expect(await previewVersion(source, 'app_home', 'en')).toBe(a)
		expect(await previewVersion(source, 'booking', 'en')).not.toBe(a)
		expect(await previewVersion(source, 'app_home', 'ar')).not.toBe(a)
	})

	it('never reads a guest: the source holds only the organization name, logo key, theme and dish names', async () => {
		const organization = await org({ dishes: ['Margherita'] })
		const source = (await loadPreviewSource(organization.id))!
		expect(Object.keys(source).sort()).toEqual([
			'colors',
			'dishes',
			'logoKey',
			'organizationName',
			'siteTheme',
		])
	})
})
