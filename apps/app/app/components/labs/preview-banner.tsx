import { Trans } from '@lingui/macro'
import { brand } from '@repo/config/brand'
import { Badge } from '@repo/ui/badge'
import { useLocation } from 'react-router'
import { previewForPath } from '#app/utils/labs/preview-path.ts'

export type PreviewBannerItem = {
	key: string
	title: string
	path: string
	feedbackUrl: string | null
}

/**
 * The "Preview" badge and feedback link on the pages of a Labs preview the
 * member turned on (#322). Renders nothing elsewhere.
 */
export function PreviewBanner({
	previews,
	orgSlug,
}: {
	previews: readonly PreviewBannerItem[]
	orgSlug: string | null
}) {
	const { pathname } = useLocation()
	if (!orgSlug || previews.length === 0) return null
	const preview = previewForPath(previews, orgSlug, pathname)
	if (!preview) return null
	const previewTitle = preview.title
	const feedback =
		preview.feedbackUrl && /^https:\/\//i.test(preview.feedbackUrl)
			? preview.feedbackUrl
			: `mailto:${brand.supportEmail}?subject=${encodeURIComponent(`Preview feedback: ${preview.title}`)}`
	return (
		<div
			className="border-border bg-muted/50 flex flex-wrap items-center gap-2 border-b px-4 py-2 text-sm"
			data-testid="preview-banner"
			data-preview={preview.key}
		>
			<Badge variant="secondary">
				<Trans>Preview</Trans>
			</Badge>
			<span>
				<Trans>{previewTitle} is a preview. Some parts are unfinished.</Trans>
			</span>
			<a href={feedback} className="underline" data-testid="preview-feedback">
				<Trans>Send feedback</Trans>
			</a>
		</div>
	)
}
