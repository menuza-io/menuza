import { type EmailBlock } from '@repo/common/email-blocks'
import {
	normalizeEmailBlocks,
	renderMarketingEmail,
} from '@repo/marketing/server/email-render'
import { resolveEmailBrandingForOrg } from '#app/utils/email-branding.server.ts'

/** Makes relative image URLs absolute so they load in a mail client. */
export function resolveBlockImageUrls(
	emailBlocks: EmailBlock[],
	originUrl: string,
): EmailBlock[] {
	return emailBlocks.map((block) => {
		if (
			block.type === 'image' &&
			typeof block.config?.url === 'string' &&
			!block.config.url.startsWith('http://') &&
			!block.config.url.startsWith('https://')
		) {
			return {
				...block,
				config: {
					...block.config,
					url: `${originUrl}${block.config.url.startsWith('/') ? '' : '/'}${block.config.url}`,
				},
			}
		}
		return block
	})
}

/** The designer's live preview, rendered in the organization's branding. */
export async function previewEmail(input: {
	organizationId: string
	blocks: unknown
	subject: string
	baseUrl: string
}): Promise<{ html: string }> {
	const branding = await resolveEmailBrandingForOrg(input.organizationId)
	const blocks = resolveBlockImageUrls(
		normalizeEmailBlocks(input.blocks),
		input.baseUrl,
	)
	const { html } = await renderMarketingEmail({
		blocks,
		theme: branding,
		socials: branding.socials,
		subject: input.subject,
	})
	return { html }
}
