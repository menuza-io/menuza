import { i18n, type MessageDescriptor } from '@lingui/core'
import { msg, t } from '@lingui/macro'
import { useLingui } from '@lingui/react'
import { requireUserId } from '@repo/auth'
import { getDomainUrl } from '@repo/common'
import { parseEmailBlocks, type EmailBlock } from '@repo/common/email-blocks'
import {
	loyaltyAudienceSchema,
	type LoyaltyAudienceFilter,
} from '@repo/common/loyalty'
import { CampaignForm, EmailBlockEditor } from '@repo/marketing'
import {
	normalizeEmailBlocks,
	renderMarketingEmail,
} from '@repo/marketing/server/email-render'
import { Button } from '@repo/ui/button'
import { PageHeader } from '@repo/ui/page-header'
import { useState } from 'react'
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

/**
 * Edit a Draft or Scheduled broadcast. It reads the message and its settings
 * from tenant-api (never a recipient). A broadcast that is already sending,
 * finished or cancelled goes back to its page.
 */

type StoredMessage = {
	id: string
	name: string
	status: string
	channel: 'email' | 'sms'
	subject: string | null
	content: string
	contentBlocks: string | null
	/** The stored narrowing: a filter, null, or 'invalid' when unreadable. */
	loyalty?: unknown
}

function readStoredLoyalty(value: unknown): {
	filter: LoyaltyAudienceFilter | null
	unreadable: boolean
} {
	if (value === null || value === undefined) {
		return { filter: null, unreadable: false }
	}
	const parsed = loyaltyAudienceSchema.safeParse(value)
	return parsed.success
		? { filter: parsed.data, unreadable: false }
		: { filter: null, unreadable: true }
}

async function readMessage(
	fetchTenant: (path: string) => Promise<Response>,
	campaignId: string,
) {
	const res = await fetchTenant(
		`/operator/marketing/campaigns/${encodeURIComponent(campaignId)}/message`,
	).catch(() => null)
	if (!res) throw new Response('Broadcast unavailable', { status: 502 })
	if (res.status === 404) {
		throw new Response('Broadcast not found', { status: 404 })
	}
	if (!res.ok) throw new Response('Broadcast unavailable', { status: 502 })
	return ((await res.json()) as { campaign: StoredMessage }).campaign
}

export async function loader({ request, params }: LoaderFunctionArgs) {
	const orgSlug = params.orgSlug || ''
	const campaignId = params.campaignId || ''
	const { orgId, fetchTenant } = await getOperatorTenantClient(request, orgSlug)
	await requireUserWithOrganizationPermission(
		request,
		orgId,
		ORG_PERMISSIONS.UPDATE_CAMPAIGN_ANY,
	)

	const campaign = await readMessage(fetchTenant, campaignId)
	if (campaign.status !== 'Draft' && campaign.status !== 'Scheduled') {
		return redirect(`/${orgSlug}/marketing/campaigns/${campaignId}`)
	}

	return {
		orgSlug,
		campaign: {
			id: campaign.id,
			name: campaign.name,
			status: campaign.status,
			channel: campaign.channel,
			subject: campaign.subject,
			content: campaign.content,
		},
		loyalty: await loadLoyaltyAudienceOptions(request, orgSlug, orgId),
		// Only a readable filter prefills; a damaged stored rule is left alone
		// on save (the field is then not posted back as a change).
		loyaltyDefaults: readStoredLoyalty(campaign.loyalty),
		blocks: parseEmailBlocks(campaign.contentBlocks),
		// A plain-text email has no designer blocks and is edited as text.
		hasBlocks: campaign.contentBlocks !== null,
	}
}

const ERRORS: Record<string, MessageDescriptor> = {
	campaign_already_sending: msg`It is already sending, so it can no longer be changed.`,
	campaign_not_editable: msg`This broadcast can no longer be edited.`,
	not_found: msg`That broadcast no longer exists.`,
	broadcast_blocked: msg`This broadcast has a problem that stops it from going out. Check the message and try again.`,
}

export async function action({ request, params }: ActionFunctionArgs) {
	const orgSlug = params.orgSlug || ''
	const campaignId = params.campaignId || ''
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

	// The primary button posts no intent; every other value must be known, so an
	// unknown one can never turn into a send.
	if (
		intent !== null &&
		intent !== 'save' &&
		intent !== 'email_preview' &&
		intent !== 'test_send'
	) {
		return { error: i18n._(msg`Something went wrong. Try again.`) }
	}

	if (intent === 'email_preview') {
		const { html } = await previewEmail({
			organizationId: orgId,
			blocks: formData.get('blocks'),
			subject: String(formData.get('subject') || ''),
			baseUrl,
		})
		return { html }
	}

	const loyalty = readLoyaltyAudienceForm(formData)
	if (loyalty.status === 'invalid') {
		return {
			error: i18n._(t`Check the loyalty audience numbers and try again.`),
		}
	}
	const stored = await readMessage(fetchTenant, campaignId)
	const subject = formData.get('subject')
	const name = formData.get('name')
	const blocksRaw = formData.get('blocks')
	let content = String(formData.get('content') ?? '')
	let contentHtml: string | undefined
	let contentBlocks: string | undefined

	// An email without designer blocks (written as plain text) is saved as plain
	// text: its stored HTML and blocks are cleared together with the text, so
	// the two representations never disagree.
	let clearDesign = false
	if (stored.channel === 'email' && typeof blocksRaw !== 'string') {
		clearDesign = true
	}
	if (stored.channel === 'email' && typeof blocksRaw === 'string') {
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
		content = rendered.text
		contentHtml = rendered.html
		contentBlocks = JSON.stringify(blocks)
	}
	if (!content) return { error: i18n._(t`Message content is required`) }

	if (intent === 'test_send') {
		const testResult = await sendTestBroadcast({
			makeFetchTenant: testSendClientFor(request, orgSlug),
			userId: await requireUserId(request),
			message: {
				channel: stored.channel === 'sms' ? 'sms' : 'email',
				subject: typeof subject === 'string' ? subject : null,
				content,
				contentHtml: contentHtml ?? null,
			},
		})
		return { testResult }
	}

	// A draft is sent by its primary button; "Save draft" and a scheduled
	// broadcast's "Save changes" only store the edit.
	const sendNow = stored.status === 'Draft' && intent !== 'save'
	const res = await fetchTenant(
		`/operator/marketing/campaigns/${encodeURIComponent(campaignId)}`,
		{
			method: 'PATCH',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name,
				subject: stored.channel === 'email' ? subject : undefined,
				content,
				contentHtml: clearDesign ? null : contentHtml,
				contentBlocks: clearDesign ? null : contentBlocks,
				// Left out (undefined) unless the member changed it: the stored rule
				// is then kept as it is.
				loyalty: loyalty.status === 'set' ? loyalty.filter : undefined,
				sendNow,
			}),
		},
	)
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: string }
		const known = body.error ? ERRORS[body.error] : undefined
		return {
			error: i18n._(known ?? msg`Failed to save the broadcast`),
		}
	}
	return redirect(`/${orgSlug}/marketing/campaigns/${campaignId}`)
}

export default function EditCampaignRoute() {
	const { _ } = useLingui()
	const {
		orgSlug,
		campaign,
		blocks: storedBlocks,
		hasBlocks,
		loyalty,
		loyaltyDefaults,
	} = useLoaderData<typeof loader>()
	const actionData = useActionData<typeof action>()
	const navigation = useNavigation()
	const isSubmitting = navigation.state === 'submitting'
	const [blocks, setBlocks] = useState<EmailBlock[]>(storedBlocks)
	const isDraft = campaign.status === 'Draft'

	return (
		<div className="flex flex-col gap-6">
			<PageHeader
				title={_(msg`Edit broadcast`)}
				description={
					isDraft
						? _(
								msg`This broadcast is a draft. Nothing is sent until you send it.`,
							)
						: _(msg`This broadcast is scheduled. Saving keeps it scheduled.`)
				}
			/>
			<Form method="post">
				<CampaignForm
					lockChannel
					audienceField={
						loyalty.enabled ? (
							<LoyaltyAudienceField
								tiers={loyalty.tiers}
								defaults={loyaltyDefaults.filter}
								unreadable={loyaltyDefaults.unreadable}
								editing
							/>
						) : undefined
					}
					canTestSend
					testResult={
						actionData && 'testResult' in actionData
							? actionData.testResult
							: null
					}
					checkBeforeSend={isDraft}
					defaults={{
						name: campaign.name,
						channel: campaign.channel,
						subject: campaign.subject,
						content: campaign.content,
					}}
					error={actionData && 'error' in actionData ? actionData.error : null}
					isSubmitting={isSubmitting}
					cancelTo={`/${orgSlug}/marketing/campaigns/${campaign.id}`}
					submitLabel={isDraft ? _(msg`Send now`) : _(msg`Save changes`)}
					submittingLabel={isDraft ? _(msg`Sending...`) : _(msg`Saving...`)}
					secondaryAction={
						isDraft ? (
							<Button
								type="submit"
								name="intent"
								value="save"
								variant="outline"
								disabled={isSubmitting}
							>
								{_(msg`Save draft`)}
							</Button>
						) : null
					}
					emailDesigner={
						hasBlocks ? (
							<>
								<input
									type="hidden"
									name="blocks"
									value={JSON.stringify(blocks)}
								/>
								<EmailBlockEditor
									blocks={blocks}
									onChange={setBlocks}
									unsubscribeLinkPreview
								/>
							</>
						) : undefined
					}
				/>
			</Form>
		</div>
	)
}
