import { db, eq, Organization } from '@repo/database'

/** The header, footer and theme the editor shows: the draft, else live. */
export async function readSiteDesign(organizationId: string) {
	const [org] = await db
		.select({
			siteHeaderConfig: Organization.siteHeaderConfig,
			siteFooterConfig: Organization.siteFooterConfig,
			siteTheme: Organization.siteTheme,
			draftHeaderConfig: Organization.draftHeaderConfig,
			draftFooterConfig: Organization.draftFooterConfig,
			draftSiteTheme: Organization.draftSiteTheme,
		})
		.from(Organization)
		.where(eq(Organization.id, organizationId))
		.limit(1)
	if (!org) throw new Error('Organization not found')
	return {
		...org,
		header: org.draftHeaderConfig ?? org.siteHeaderConfig,
		footer: org.draftFooterConfig ?? org.siteFooterConfig,
		theme: org.draftSiteTheme ?? org.siteTheme,
	}
}
