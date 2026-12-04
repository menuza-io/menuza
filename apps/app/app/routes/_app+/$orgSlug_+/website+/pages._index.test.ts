import { auditService } from '@repo/audit'
import {
	db,
	eq,
	Organization,
	WebsitePage,
	WebsitePageSection,
} from '@repo/database'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loader as sitePageLoader } from '#app/routes/resources+/sites.page.ts'
import type * as KvCacheModule from '#app/utils/sites/kv-cache.server.ts'
import { purgeOrganizationSiteCache } from '#app/utils/sites/kv-cache.server.ts'
import { insertTestUser } from '#tests/dashboard-utils.ts'
import {
	createAuthenticatedRequest,
	createTestOrganization,
	createTestSession,
} from '#tests/test-utils.ts'
import { action } from './pages._index.tsx'

vi.mock('#app/utils/sites/kv-cache.server.ts', async (importOriginal) => {
	const actual = await importOriginal<typeof KvCacheModule>()
	return { ...actual, purgeOrganizationSiteCache: vi.fn() }
})

async function setup() {
	const user = await insertTestUser()
	const organization = await createTestOrganization(user.id, 'admin')
	const customDomain = `${organization.slug}.example.com`
	await db
		.update(Organization)
		.set({ sitePublished: true, customDomain })
		.where(eq(Organization.id, organization.id))
	const [page] = await db
		.insert(WebsitePage)
		.values({
			organizationId: organization.id,
			createdById: user.id,
			title: 'About',
			slug: 'about',
			status: 'draft',
		})
		.returning({ id: WebsitePage.id })
	const [section] = await db
		.insert(WebsitePageSection)
		.values({
			pageId: page!.id,
			type: 'content',
			position: 0,
			config: JSON.stringify({ title: 'Our story' }),
		})
		.returning({ id: WebsitePageSection.id })
	const { cookie } = await createTestSession(user.id)
	return {
		organization: { ...organization, customDomain },
		cookie,
		pageId: page!.id,
		sectionId: section!.id,
	}
}

async function post(
	orgSlug: string,
	cookie: string,
	fields: Record<string, string>,
) {
	const body = new FormData()
	for (const [key, value] of Object.entries(fields)) body.set(key, value)
	return (await action({
		request: createAuthenticatedRequest(
			`http://localhost:3000/${orgSlug}/website/pages?index`,
			{ method: 'POST', body },
			cookie,
		),
		params: { orgSlug },
		context: {},
	} as never)) as Response
}

async function fetchSitePage(orgSlug: string, pageSlug: string) {
	try {
		return (await sitePageLoader({
			request: new Request(
				`http://localhost/resources/sites/page?slug=${orgSlug}&page=${pageSlug}`,
			),
			params: {},
			context: {},
		} as never)) as Response
	} catch (thrown) {
		if (thrown instanceof Response) return thrown
		throw thrown
	}
}

describe('website pages list actions', () => {
	beforeEach(() => {
		vi.mocked(purgeOrganizationSiteCache).mockReset().mockResolvedValue(true)
	})

	it('publishes a snapshot, so later edits stay off the public site', async () => {
		const { organization, cookie, pageId, sectionId } = await setup()

		const response = await post(organization.slug, cookie, {
			intent: 'publish-page',
			pageId,
		})
		expect(response.status).toBe(200)

		// What the editor's update-section intent writes: the working copy only.
		await db
			.update(WebsitePageSection)
			.set({ config: JSON.stringify({ title: 'Unannounced merger' }) })
			.where(eq(WebsitePageSection.id, sectionId))

		const sitePage = await fetchSitePage(organization.slug, 'about')
		expect(sitePage.status).toBe(200)
		const body = (await sitePage.json()) as {
			sections: Array<{ type: string; config: Record<string, unknown> }>
		}
		expect(
			body.sections.find((section) => section.type === 'content')?.config.title,
		).toBe('Our story')
		expect(JSON.stringify(body)).not.toContain('Unannounced merger')
	})

	it('purges the public site cache after publish, unpublish and delete', async () => {
		const { organization, cookie, pageId } = await setup()

		for (const intent of ['publish-page', 'unpublish-page', 'delete-page']) {
			vi.mocked(purgeOrganizationSiteCache).mockClear()
			const response = await post(organization.slug, cookie, {
				intent,
				pageId,
			})
			expect(response.status).toBe(200)
			expect(await response.json()).toMatchObject({ status: 'success' })
			expect(purgeOrganizationSiteCache).toHaveBeenCalledWith(
				organization.id,
				organization.slug,
				organization.customDomain,
			)
		}
		expect((await fetchSitePage(organization.slug, 'about')).status).toBe(404)
	})
})

describe('website pages import', () => {
	const file = (content: string) =>
		new File([content], 'pages.json', { type: 'application/json' })
	const payload = (pages: unknown) =>
		JSON.stringify({ format: 'epic-startup.pages', version: 1, pages })

	async function importFile(
		orgSlug: string,
		cookie: string,
		upload: File,
		headers: Record<string, string> = {},
	) {
		const body = new FormData()
		body.set('intent', 'import-pages')
		body.set('file', upload)
		return (await action({
			request: createAuthenticatedRequest(
				`http://localhost:3000/${orgSlug}/website/pages?index`,
				{ method: 'POST', body, headers },
				cookie,
			),
			params: { orgSlug },
			context: {},
		} as never)) as Response
	}

	it('imports every page as a draft in one go and logs it', async () => {
		const audit = vi.spyOn(auditService, 'log').mockResolvedValue(undefined)
		const { organization, cookie } = await setup()
		const response = await importFile(
			organization.slug,
			cookie,
			file(
				payload([
					{
						title: 'About',
						slug: 'about',
						sections: [{ type: 'faq', config: { title: 'Q' } }],
					},
					{ title: 'Menu', slug: 'menu', sections: [] },
				]),
			),
		)
		expect(response.status).toBe(200)
		expect(await response.json()).toMatchObject({
			status: 'success',
			imported: 2,
			skipped: 0,
		})
		const pages = await db
			.select({
				slug: WebsitePage.slug,
				status: WebsitePage.status,
				isHomePage: WebsitePage.isHomePage,
			})
			.from(WebsitePage)
			.where(eq(WebsitePage.organizationId, organization.id))
		// The existing "about" page keeps its slug; the import gets a new one.
		expect(pages.map((page) => page.slug).sort()).toEqual([
			'about',
			'about-2',
			'menu',
		])
		expect(pages.filter((page) => page.isHomePage)).toHaveLength(0)
		expect(audit).toHaveBeenCalledWith(
			expect.objectContaining({
				action: 'website_pages_imported',
				organizationId: organization.id,
			}),
		)
	})

	it('rejects an invalid file and imports nothing', async () => {
		const { organization, cookie } = await setup()
		const response = await importFile(organization.slug, cookie, file('nope'))
		expect(response.status).toBe(400)
		expect(await response.json()).toMatchObject({ error: 'invalid' })
		const pages = await db
			.select({ id: WebsitePage.id })
			.from(WebsitePage)
			.where(eq(WebsitePage.organizationId, organization.id))
		expect(pages).toHaveLength(1)
	})

	it('rejects a too large file, by Content-Length before it is read and by size after', async () => {
		const { organization, cookie } = await setup()
		const declared = await importFile(organization.slug, cookie, file('{}'), {
			'content-length': String(6 * 1024 * 1024),
		})
		expect(declared.status).toBe(413)
		expect(await declared.json()).toMatchObject({ error: 'too_large' })
		const read = await importFile(
			organization.slug,
			cookie,
			file(' '.repeat(5 * 1024 * 1024 + 1)),
		)
		expect(read.status).toBe(413)
		expect(await read.json()).toMatchObject({ error: 'too_large' })
	})

	it('refuses a member without website update permission', async () => {
		const user = await insertTestUser()
		const organization = await createTestOrganization(user.id, 'viewer')
		const { cookie } = await createTestSession(user.id)
		let status = 0
		try {
			const response = await importFile(
				organization.slug,
				cookie,
				file(payload([{ title: 'X', slug: 'x', sections: [] }])),
			)
			status = response.status
		} catch (thrown) {
			if (!(thrown instanceof Response)) throw thrown
			status = thrown.status
		}
		expect([401, 403]).toContain(status)
		const pages = await db
			.select({ id: WebsitePage.id })
			.from(WebsitePage)
			.where(eq(WebsitePage.organizationId, organization.id))
		expect(pages).toHaveLength(0)
	})
})
