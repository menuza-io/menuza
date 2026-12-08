import { auditService, AuditAction } from '@repo/audit'
import { requireUserWithRole } from '@repo/auth'
import { type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'
import { FeatureDefinitions } from '#app/components/admin/feature-definitions.tsx'
import {
	deleteDefinition,
	listDefinitions,
	loadAdoption,
	loadDemand,
	saveDefinition,
	withdrawPreview,
} from '#app/utils/feature-definitions.server.ts'
import {
	notifyFeatureRequesters,
	notifyLabsWithdrawn,
} from '#app/utils/feature-notify.server.ts'

/**
 * Admin, Features (#322, #323): which flags are offered in Labs (and to whom),
 * which unavailable features show a "tell me when it's ready" page, how many
 * organizations asked for each, and which opted in to each preview.
 */
export async function loader({ request }: LoaderFunctionArgs) {
	await requireUserWithRole(request, 'admin')
	const [definitions, demand, adoption] = await Promise.all([
		listDefinitions(),
		loadDemand(),
		loadAdoption(),
	])
	return { definitions, demand, adoption }
}

const listField = (formData: FormData, name: string) =>
	formData.getAll(name).map(String).filter(Boolean)

export async function action({ request }: ActionFunctionArgs) {
	const adminUserId = await requireUserWithRole(request, 'admin')
	const form = await request.formData()
	const intent = form.get('intent')
	const log = (details: string, metadata: Record<string, unknown>) =>
		auditService.logAdminOperation(
			AuditAction.ADMIN_CONFIG_CHANGED,
			adminUserId,
			details,
			{ resource: 'feature_definition', ...metadata },
			request,
		)

	if (intent === 'save') {
		const result = await saveDefinition({
			key: form.get('key'),
			title: form.get('title'),
			description: form.get('description') ?? '',
			unfinished: form.get('unfinished') ?? '',
			labs: form.get('labs') === 'on',
			reoffer: form.get('reoffer') === 'on',
			labsScope: form.get('labsScope') ?? 'organization',
			labsPlans: listField(form, 'labsPlans'),
			labsRegions: listField(form, 'labsRegions'),
			feedbackUrl: form.get('feedbackUrl') ?? '',
			labsPath: form.get('labsPath') ?? '',
			announced: form.get('announced') === 'on',
			announcedReason: form.get('announcedReason') ?? 'rollout',
			announcedRegions: listField(form, 'announcedRegions'),
			moduleKey: form.get('moduleKey') ?? '',
			previewKind: form.get('previewKind') ?? '',
		})
		if (!result.ok) {
			return Response.json(
				{ error: result.refusal, field: result.field },
				{ status: result.refusal === 'labs_not_allowed' ? 403 : 400 },
			)
		}
		await log(`Saved markers for ${String(form.get('key'))}`, {
			action: 'save',
			key: form.get('key'),
			labs: form.get('labs') === 'on',
			announced: form.get('announced') === 'on',
		})
		return Response.json({ ok: true })
	}

	const key = z.string().min(1).max(80).safeParse(form.get('key'))
	if (!key.success) return Response.json({ error: 'invalid' }, { status: 400 })

	if (intent === 'delete') {
		await deleteDefinition(key.data)
		await log(`Removed markers for ${key.data}`, {
			action: 'delete',
			key: key.data,
		})
		return Response.json({ ok: true })
	}

	if (intent === 'withdraw') {
		const notice =
			String(form.get('notice') ?? '')
				.trim()
				.slice(0, 400) || null
		const { organizationIds } = await withdrawPreview(key.data, notice)
		await log(`Withdrew the ${key.data} preview`, {
			action: 'withdraw',
			key: key.data,
			organizations: organizationIds.length,
		})
		const answer = await notifyLabsWithdrawn(key.data, organizationIds)
		return Response.json({
			ok: true,
			withdrawn: organizationIds.length,
			notice: answer,
		})
	}

	if (intent === 'notify') {
		const answer = await notifyFeatureRequesters(key.data)
		await log(`Notified requesters of ${key.data}`, {
			action: 'notify',
			key: key.data,
			result: answer.status === 'answered' ? answer.notified : 'unavailable',
		})
		return Response.json({ ok: true, notice: answer })
	}

	return Response.json({ error: 'invalid_intent' }, { status: 400 })
}

export default function FeaturesAdmin() {
	return <FeatureDefinitions />
}
