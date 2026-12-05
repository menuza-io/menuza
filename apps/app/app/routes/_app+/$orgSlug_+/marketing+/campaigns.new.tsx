import { i18n } from '@lingui/core'
import { msg, t } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { requireUserId } from '@repo/auth'
import { getDomainUrl } from '@repo/common'
import {
	buildEmailTemplateBlocks,
	type EmailBlock,
} from '@repo/common/email-blocks'
import { CampaignForm, EmailBlockEditor } from '@repo/marketing'
import {
	normalizeEmailBlocks,
	renderMarketingEmail,
} from '@repo/marketing/server/email-render'
import { PageHeader } from '@repo/ui/page-header'
import { useCallback, useRef, useState } from 'react'
import {
	Form,
	redirect,
	useActionData,
	useLoaderData,
	useNavigation,
	type ActionFunctionArgs,
	type LoaderFunctionArgs,
} from 'react-router'
import { LoyaltyAudienceField } from '#app/components/loyalty/loyalty-audience-field.tsx'
import {
	MediaLibraryPicker,
	type MediaLibraryAsset,
} from '#app/components/media-library/media-library-picker.tsx'
import {
	previewEmail,
	resolveBlockImageUrls,
} from '#app/utils/email/designer.server.ts'
import { resolveEmailBrandingForOrg } from '#app/utils/email-branding.server.ts'
import {
	loadLoyaltyAudienceOptions,
	readLoyaltyAudienceForm,
} from '#app/utils/loyalty/audience.server.ts'
import {
	sendTestBroadcast,
	testSendClientFor,
} from '#app/utils/marketing/campaign-test-send.server.ts'
import {
	ORG_PERMISSIONS,
	requireUserWithOrganizationPermission,
} from '#app/utils/organization/permissions.server.ts'
import { getOperatorTenantClient } from '#app/utils/tenant-api.server.ts'

function EmailDesignerField({ orgSlug }: { orgSlug: string }) {
	const [blocks, setBlocks] = useState<EmailBlock[]>(() =>
		buildEmailTemplateBlocks('welcome'),
	)
	const [libraryPickerOpen, setLibraryPickerOpen] = useState(false)
	const onSelectCallbackRef = useRef<
		((url: string, alt: string) => void) | null
	>(null)

	const handleChooseImage = useCallback(
		(onSelect: (url: string, alt: string) => void) => {
			onSelectCallbackRef.current = onSelect
			setLibraryPickerOpen(true)
		},
		[],
	)

	const handleAssetSelected = useCallback((asset: MediaLibraryAsset) => {
		if (onSelectCallbackRef.current) {
			const baseUrl =
				typeof window !== 'undefined' ? window.location.origin : ''
			const resolvedUrl =
				asset.url.startsWith('http://') || asset.url.startsWith('https://')
					? asset.url
					: `${baseUrl}${asset.url.startsWith('/') ? '' : '/'}${asset.url}`
			onSelectCallbackRef.current(
				resolvedUrl,
				asset.altText || asset.fileName || '',
			)
			onSelectCallbackRef.current = null
		}
	}, [])

	return (
		<div className="space-y-3">
			<input type="hidden" name="blocks" value={JSON.stringify(blocks)} />
			<EmailBlockEditor
				blocks={blocks}
				onChange={setBlocks}
				onChooseImageFromLibrary={orgSlug ? handleChooseImage : undefined}
				// Sent broadcast emails carry a signed unsubscribe link.
				unsubscribeLinkPreview
				templatesEndpoint={
					orgSlug ? `/${orgSlug}/marketing/templates/designer` : undefined
				}
			/>
			{orgSlug ? (
				<MediaLibraryPicker
					orgSlug={orgSlug}
					open={libraryPickerOpen}
					onOpenChange={setLibraryPickerOpen}
					onSelect={handleAssetSelected}
					trigger={null}
				/>
			) : null}
		</div>
	)
}

export async function loader({ request, params }: LoaderFunctionArgs) {
	const orgSlug = params.orgSlug || ''
	const { orgId } = await getOperatorTenantClient(request, orgSlug)

	await requireUserWithOrganizationPermission(
		request,
		orgId,
		ORG_PERMISSIONS.UPDATE_CAMPAIGN_ANY,
	)

	return {
		orgSlug,
		loyalty: await loadLoyaltyAudienceOptions(request, orgSlug, orgId),
	}
}

export async function action({ request, params }: ActionFunctionArgs) {
	const orgSlug = params.orgSlug || ''
	const { orgId, fetchTenant } = await getOperatorTenantClient(
		request,
		orgSlug,
		{ canUpdate: true },
	)

	await requireUserWithOrganizationPermission(
		request,
		orgId,
		ORG_PERMISSIONS.UPDATE_CAMPAIGN_ANY,
	)

	const formData = await request.formData()
	const intent = formData.get('intent')
	const baseUrl = getDomainUrl(request)

	if (intent === 'email_preview') {
		const { html } = await previewEmail({
			organizationId: orgId,
			blocks: formData.get('blocks'),
			subject: String(formData.get('subject') || ''),
			baseUrl,
		})
		return { html }
	}

	const name = formData.get('name')
	const channel = formData.get('channel')
	const subject = formData.get('subject')
	const content = formData.get('content')
	const blocksRaw = formData.get('blocks')

	let resolvedContent = typeof content === 'string' ? content : ''
	let contentHtml: string | undefined
	let contentBlocks: string | undefined

	if (
		channel === 'email' &&
		typeof blocksRaw === 'string' &&
		blocksRaw.trim()
	) {
		const branding = await resolveEmailBrandingForOrg(orgId)
		const blocks = resolveBlockImageUrls(
			normalizeEmailBlocks(blocksRaw),
			baseUrl,
		)
		if (blocks.length === 0) {
			return { error: i18n._(t`Add at least one email block`) }
		}
		const rendered = await renderMarketingEmail({
			blocks,
			theme: branding,
			socials: branding.socials,
			subject: typeof subject === 'string' ? subject : '',
		})
		resolvedContent = rendered.text
		contentHtml = rendered.html
		contentBlocks = JSON.stringify(blocks)
	}

	if (!resolvedContent) {
		return { error: i18n._(t`Message content is required`) }
	}

	if (intent === 'test_send') {
		const testResult = await sendTestBroadcast({
			makeFetchTenant: testSendClientFor(request, orgSlug),
			userId: await requireUserId(request),
			message: {
				channel: channel === 'sms' ? 'sms' : 'email',
				subject: typeof subject === 'string' ? subject : null,
				content: resolvedContent,
				contentHtml: contentHtml ?? null,
			},
		})
		return { testResult }
	}

	const loyalty = readLoyaltyAudienceForm(formData)
	if (loyalty.status === 'invalid') {
		return {
			error: i18n._(t`Check the loyalty audience numbers and try again.`),
		}
	}

	const createRes = await fetchTenant('/operator/marketing/campaigns', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			name,
			channel,
			subject,
			content: resolvedContent,
			contentHtml,
			contentBlocks,
			...(loyalty.status === 'set' && loyalty.filter
				? { loyalty: loyalty.filter }
				: {}),
		}),
	})

	if (!createRes.ok) {
		const err = await createRes.json().catch(() => ({}))
		if ((err as { error?: string }).error === 'broadcast_blocked') {
			return {
				error: i18n._(
					t`This broadcast has a problem that stops it from going out. Check the message and try again.`,
				),
			}
		}
		return {
			error:
				(err as { error?: string }).error ||
				i18n._(t`Failed to create and dispatch campaign`),
		}
	}

	return redirect(`/${orgSlug}/marketing/campaigns`)
}

export default function NewCampaignRoute() {
	const { _ } = useLingui()
	const { orgSlug, loyalty } = useLoaderData<typeof loader>()
	const actionData = useActionData<typeof action>()
	const navigation = useNavigation()
	const isSubmitting = navigation.state === 'submitting'

	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				title={_(msg`New broadcast`)}
				description={_(msg`Send a one-time email or SMS to your audience.`)}
			/>

			<Form method="post">
				<CampaignForm
					error={actionData && 'error' in actionData ? actionData.error : null}
					isSubmitting={isSubmitting}
					cancelTo=".."
					canTestSend
					testResult={
						actionData && 'testResult' in actionData
							? actionData.testResult
							: null
					}
					audienceField={
						loyalty.enabled ? (
							<LoyaltyAudienceField tiers={loyalty.tiers} />
						) : undefined
					}
					emailDesigner={<EmailDesignerField orgSlug={orgSlug} />}
				/>
			</Form>
		</div>
	)
}
