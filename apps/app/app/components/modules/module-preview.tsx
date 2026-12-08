import { type MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { isModuleKey, type ModuleKey } from '@repo/common/modules'
import {
	claimForPreview,
	isPreviewKind,
	MODULE_PREVIEW_KIND,
	type PreviewKind,
} from '#app/utils/modules/preview.ts'

const CLAIM_COPY: Partial<Record<PreviewKind, MessageDescriptor>> = {
	app_home: msg`Guests with the app reorder more often.`,
	loyalty_wallet: msg`Rewards give guests a reason to come back.`,
}

/**
 * The restaurant's own branded preview of a feature (#326) with its one-line
 * approved claim (only where an approved claim exists). The image is built on
 * the server from the logo, colours and name, with sample dishes and names only; with
 * no logo or menu yet it is the neutral illustration.
 */
export function ModulePreview({
	orgSlug,
	module,
}: {
	orgSlug: string
	module: ModuleKey | PreviewKind
}) {
	const { _, i18n } = useLingui()
	const kind: PreviewKind | null = isModuleKey(module)
		? MODULE_PREVIEW_KIND[module]
		: isPreviewKind(module)
			? module
			: null
	if (!kind) return null
	const claim = claimForPreview(kind)
	const claimCopy = claim ? CLAIM_COPY[kind] : undefined
	const lng = i18n.locale.startsWith('ar') ? 'ar' : 'en'
	return (
		<figure className="flex flex-col gap-2" data-testid="module-preview">
			<img
				src={`/${orgSlug}/module-preview/${module}?lng=${lng}`}
				alt={_(msg`A preview of this feature with your restaurant's branding`)}
				className="border-border w-full rounded-lg border"
				loading="lazy"
			/>
			{claim && claimCopy ? (
				<figcaption className="text-muted-foreground text-sm">
					{_(claimCopy)}
				</figcaption>
			) : null}
		</figure>
	)
}
