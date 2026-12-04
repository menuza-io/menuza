import { AuditAction, auditService } from '@repo/audit'
import { requireUserWithRole } from '@repo/auth'
import {
	APP_VERSION_APPS,
	APP_VERSION_PLATFORMS,
	type AppVersionApp,
	appVersionPolicyInputSchema,
	type AppVersionPlatform,
} from '@repo/common/app-version'
import { AppVersionPolicy, and, db, eq } from '@repo/database'
import { type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router'

/**
 * Admin, App versions: the recommended and minimum version of the
 * operator app and the customer app on each platform, with a message and the
 * store listing the Update button opens. The apps read the result through the
 * public `GET /resources/app-version` route.
 */

export type AppVersionRow = {
	app: AppVersionApp
	platform: AppVersionPlatform
	recommendedVersion: string
	minimumVersion: string
	message: string
	storeUrl: string
	updatedAt: string | null
}

/** One row per app and platform, in a fixed order; blanks where nothing is set. */
export async function listAppVersionPolicies(): Promise<AppVersionRow[]> {
	const stored = await db.select().from(AppVersionPolicy)
	const rows: AppVersionRow[] = []
	for (const app of APP_VERSION_APPS) {
		for (const platform of APP_VERSION_PLATFORMS) {
			const row = stored.find(
				(candidate) => candidate.app === app && candidate.platform === platform,
			)
			rows.push({
				app,
				platform,
				recommendedVersion: row?.recommendedVersion ?? '',
				minimumVersion: row?.minimumVersion ?? '',
				message: row?.message ?? '',
				storeUrl: row?.storeUrl ?? '',
				updatedAt: row?.updatedAt.toISOString() ?? null,
			})
		}
	}
	return rows
}

function blankToNull(value: FormDataEntryValue | null): string | null {
	// A file part is passed on unchanged so validation rejects it, never clears.
	if (value !== null && typeof value !== 'string') return value as never
	if (value === null) return null
	const text = value.trim()
	return text === '' ? null : text
}

export async function saveAppVersionPolicy(input: {
	adminUserId: string
	form: FormData
	request?: Request
}) {
	const parsed = appVersionPolicyInputSchema.safeParse({
		app: input.form.get('app'),
		platform: input.form.get('platform'),
		recommendedVersion: blankToNull(input.form.get('recommendedVersion')),
		minimumVersion: blankToNull(input.form.get('minimumVersion')),
		message: blankToNull(input.form.get('message')),
		storeUrl: blankToNull(input.form.get('storeUrl')),
	})
	if (!parsed.success) {
		const errors: Record<string, string> = {}
		for (const issue of parsed.error.issues) {
			errors[String(issue.path[0] ?? 'form')] ??= issue.message
		}
		return { ok: false as const, errors }
	}
	const value = parsed.data
	const values = {
		recommendedVersion: value.recommendedVersion ?? null,
		minimumVersion: value.minimumVersion ?? null,
		message: value.message ?? null,
		storeUrl: value.storeUrl ?? null,
		updatedById: input.adminUserId,
	}
	const [existing] = await db
		.select({ id: AppVersionPolicy.id })
		.from(AppVersionPolicy)
		.where(
			and(
				eq(AppVersionPolicy.app, value.app),
				eq(AppVersionPolicy.platform, value.platform),
			),
		)
		.limit(1)
	if (existing) {
		await db
			.update(AppVersionPolicy)
			.set(values)
			.where(eq(AppVersionPolicy.id, existing.id))
	} else {
		await db
			.insert(AppVersionPolicy)
			.values({ app: value.app, platform: value.platform, ...values })
			.onConflictDoUpdate({
				target: [AppVersionPolicy.app, AppVersionPolicy.platform],
				set: values,
			})
	}
	try {
		await auditService.log({
			action: AuditAction.APP_VERSION_POLICY_UPDATED,
			userId: input.adminUserId,
			details: `Set the ${value.app} app version policy for ${value.platform}.`,
			resourceType: 'app_version_policy',
			resourceId: `${value.app}:${value.platform}`,
			metadata: {
				recommendedVersion: values.recommendedVersion,
				minimumVersion: values.minimumVersion,
			},
			request: input.request,
		})
	} catch {
		// A log line never undoes a saved policy.
	}
	return { ok: true as const }
}

export async function loader({ request }: LoaderFunctionArgs) {
	await requireUserWithRole(request, 'admin')
	return { policies: await listAppVersionPolicies() }
}

export async function action({ request }: ActionFunctionArgs) {
	const adminUserId = await requireUserWithRole(request, 'admin')
	let form: FormData
	try {
		form = await request.formData()
	} catch {
		return Response.json(
			{
				status: 'error',
				app: '',
				platform: '',
				errors: { form: 'Invalid form' },
			},
			{ status: 400 },
		)
	}
	const which = {
		app: String(form.get('app') ?? ''),
		platform: String(form.get('platform') ?? ''),
	}
	const result = await saveAppVersionPolicy({ adminUserId, form, request })
	if (!result.ok) {
		return Response.json(
			{ status: 'error', ...which, errors: result.errors },
			{ status: 400 },
		)
	}
	return Response.json({ status: 'success', ...which })
}
