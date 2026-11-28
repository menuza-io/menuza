import { AuditAction, auditService } from '@repo/audit'
import { requireUserId, userHasOrganizationPermission } from '@repo/auth'
import {
	type OrderCallLanguage,
	orderCallLanguageFor,
	readUnstartedOrderCall,
	toNanpE164,
	UNSTARTED_CALL_DEFAULT_WAIT_MINUTES,
	UNSTARTED_CALL_MAX_WAIT_MINUTES,
	UNSTARTED_CALL_MIN_WAIT_MINUTES,
	UNSTARTED_CALL_TESTS_PER_HOUR,
} from '@repo/common/order-calls'
import { and, db, eq, OrganizationLocation } from '@repo/database'
import { type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router'
import { ENV } from 'varlock/env'
import { z } from 'zod'
import { resolveMemberLocationIds } from '#app/utils/location/member-scope.server.ts'
import {
	callTarget,
	isCallRegionSupported,
	isUnstartedCallEnabled,
	loadCallLocation,
	recordTestCall,
} from '#app/utils/orders/unstarted-call.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	ORG_PERMISSIONS,
	requireUserWithOrganizationPermission,
} from '#app/utils/organization/permissions.server.ts'
import { checkRateLimit } from '#app/utils/rate-limit.server.ts'
import { resolveRegionalTenantApiUrls } from '#app/utils/tenant-api.server.ts'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * Settings, Locations, Order alerts: "Call us if an order is not started"
 * (#258). The switch, the number to ring (the location's phone until another is
 * typed) and the wait; "Call me now" rings the number once with a sample order.
 * Offered only while the organization has `orders.unstarted_call` on, the kill
 * switch is not off and the location's data region has a voice route (the US):
 * otherwise the answer says `available: false` and nothing is written. Viewing
 * needs `read:settings:any`, changing needs `update:settings:any`, and a member
 * limited to some locations cannot touch another's.
 */
async function authorize(
	request: Request,
	params: LoaderFunctionArgs['params'],
	permission:
		| typeof ORG_PERMISSIONS.READ_SETTINGS_ANY
		| typeof ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
		dataRegion: true,
		siteDefaultLocale: true,
	})
	await requireUserWithOrganizationPermission(
		request,
		organization.id!,
		permission,
	)
	const locationId = params.locationId
	if (!locationId) {
		throw new Response('Location ID is required', { status: 400 })
	}
	const scope = await resolveMemberLocationIds(userId, organization.id!)
	if (scope !== null && !scope.includes(locationId)) {
		throw new Response('Forbidden', { status: 403 })
	}
	const location = await loadCallLocation(organization.id!, locationId)
	if (!location) throw new Response('Location not found', { status: 404 })
	return { userId, organization, location }
}

async function available(organization: {
	id?: string
	dataRegion?: string | null
}) {
	return (
		isCallRegionSupported(organization.dataRegion) &&
		(await isUnstartedCallEnabled(organization.id!))
	)
}

function view(
	location: NonNullable<Awaited<ReturnType<typeof authorize>>['location']>,
	canEdit: boolean,
) {
	const setting = readUnstartedOrderCall(location.unstartedOrderCall)
	return {
		available: true as const,
		canEdit,
		enabled: setting.enabled,
		/** What was typed; null: the location's phone is used. */
		phone: setting.phone,
		/** The location's own phone, as the number the call falls back to. */
		defaultPhone: toNanpE164(location.phone),
		waitMinutes: setting.waitMinutes,
		defaultWaitMinutes: UNSTARTED_CALL_DEFAULT_WAIT_MINUTES,
		minWaitMinutes: UNSTARTED_CALL_MIN_WAIT_MINUTES,
		maxWaitMinutes: UNSTARTED_CALL_MAX_WAIT_MINUTES,
	}
}

export async function loader({ request, params }: LoaderFunctionArgs) {
	const { userId, organization, location } = await authorize(
		request,
		params,
		ORG_PERMISSIONS.READ_SETTINGS_ANY,
	)
	if (!(await available(organization))) {
		return Response.json({ available: false }, { headers: NO_STORE })
	}
	const canEdit = await userHasOrganizationPermission(
		userId,
		organization.id!,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	return Response.json(view(location, canEdit), { headers: NO_STORE })
}

const phoneField = z
	.string()
	.trim()
	.max(40)
	.transform((value) =>
		value === '' ? null : (toNanpE164(value) ?? 'invalid'),
	)

const intentSchema = z.discriminatedUnion('intent', [
	z.object({
		intent: z.literal('save'),
		enabled: z.enum(['true', 'false']).transform((value) => value === 'true'),
		phone: phoneField,
		waitMinutes: z.coerce
			.number()
			.int()
			.min(UNSTARTED_CALL_MIN_WAIT_MINUTES)
			.max(UNSTARTED_CALL_MAX_WAIT_MINUTES),
	}),
	z.object({
		intent: z.literal('call_me_now'),
		phone: phoneField,
	}),
])

function fail(status: number, error: string) {
	return Response.json({ ok: false, error }, { status, headers: NO_STORE })
}

export async function action({ request, params }: ActionFunctionArgs) {
	if (request.method !== 'POST') return fail(405, 'method_not_allowed')
	const { userId, organization, location } = await authorize(
		request,
		params,
		ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
	)
	if (!(await available(organization))) return fail(404, 'not_found')
	const parsed = intentSchema.safeParse(
		Object.fromEntries(await request.formData()),
	)
	if (!parsed.success) return fail(400, 'invalid_request')
	const input = parsed.data
	if (input.phone === 'invalid') return fail(400, 'invalid_phone')

	if (input.intent === 'save') {
		const next = {
			enabled: input.enabled,
			phone: input.phone,
			waitMinutes: input.waitMinutes,
		}
		// Switching it on needs a number to ring: the one typed or the location's.
		if (next.enabled && !(next.phone ?? toNanpE164(location.phone))) {
			return fail(400, 'no_number')
		}
		await db
			.update(OrganizationLocation)
			.set({ unstartedOrderCall: JSON.stringify(next) })
			.where(
				and(
					eq(OrganizationLocation.id, location.id),
					eq(OrganizationLocation.organizationId, organization.id!),
				),
			)
		await auditService.log({
			action: AuditAction.ORDER_UNSTARTED_CALL_UPDATED,
			userId,
			organizationId: organization.id!,
			resourceType: 'organization_location',
			resourceId: location.id,
			details: 'Order not started call settings updated',
			// Whether a number is set, never the number itself.
			metadata: {
				enabled: next.enabled,
				waitMinutes: next.waitMinutes,
				ownNumber: next.phone !== null,
			},
			request,
		})
		const saved = { ...location, unstartedOrderCall: JSON.stringify(next) }
		return Response.json(
			{ ...view(saved, true), ok: true },
			{ headers: NO_STORE },
		)
	}

	// "Call me now": the number typed, else the one saved, else the location's.
	const target = input.phone ?? callTarget(location)
	if (!target) return fail(400, 'no_number')
	const limit = await checkRateLimit(
		{ type: 'user', value: `${userId}:${location.id}` },
		{
			scope: 'order-call-test',
			maxRequests: UNSTARTED_CALL_TESTS_PER_HOUR,
			windowMs: 60 * 60 * 1000,
		},
	)
	if (!limit.allowed) return fail(429, 'rate_limited')
	const language: OrderCallLanguage = orderCallLanguageFor(
		organization.siteDefaultLocale,
	)
	const callRef = crypto.randomUUID().replace(/-/g, '')
	const { tenantApiUrl } = resolveRegionalTenantApiUrls(
		organization.dataRegion ?? 'us',
	)
	try {
		const response = await fetch(`${tenantApiUrl}/api/order-calls/test`, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${ENV.INTERNAL_COMMAND_TOKEN}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({
				orgId: organization.id,
				locationId: location.id,
				phone: target,
				language,
				callRef,
			}),
			signal: AbortSignal.timeout(12_000),
		})
		if (!response.ok) return fail(502, 'call_failed')
	} catch {
		return fail(502, 'call_failed')
	}
	await recordTestCall({
		organizationId: organization.id!,
		locationId: location.id,
		callRef,
		userId,
	})
	return Response.json({ ok: true, called: true }, { headers: NO_STORE })
}
