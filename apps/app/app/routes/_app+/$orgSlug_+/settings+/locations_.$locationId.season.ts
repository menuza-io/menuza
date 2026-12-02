import { requireUserId, userHasOrganizationPermission } from '@repo/auth'
import {
	earliestResumeDate,
	seasonPauseEndsAt,
	isSeasonPaused,
} from '@repo/common/season-pause'
import { db, eq, and, OrganizationLocation } from '@repo/database'
import { locationLocalClock } from '@repo/opening-hours'
import { type ActionFunctionArgs, type LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'
import { resolveMemberLocationIds } from '#app/utils/location/member-scope.server.ts'
import {
	pauseSeason,
	resumeSeason,
	SEASON_PAUSE_STATUS,
} from '#app/utils/location/season-pause.server.ts'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import {
	ORG_PERMISSIONS,
	userIsOrganizationAdmin,
} from '#app/utils/organization/permissions.server.ts'

const NO_STORE = { 'Cache-Control': 'private, no-store' }

/**
 * Settings, Locations, a location, "Pause season" (#128). Viewing needs
 * `read:settings:any`; pausing and resuming need `update:settings:any` and the
 * billing-admin (owner) role, because they change what is billed. A member
 * limited to some locations cannot touch another's.
 */
async function authorize(
	request: Request,
	params: LoaderFunctionArgs['params'],
	write: boolean,
) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
		slug: true,
		dataRegion: true,
	})
	const canRead = await userHasOrganizationPermission(
		userId,
		organization.id!,
		ORG_PERMISSIONS.READ_SETTINGS_ANY,
	)
	if (!canRead) throw new Response('Forbidden', { status: 403 })
	const canChange =
		(await userHasOrganizationPermission(
			userId,
			organization.id!,
			ORG_PERMISSIONS.UPDATE_SETTINGS_ANY,
		)) && (await userIsOrganizationAdmin(userId, organization.id!))
	if (write && !canChange) throw new Response('Forbidden', { status: 403 })
	const locationId = params.locationId
	if (!locationId)
		throw new Response('Location ID is required', { status: 400 })
	const scope = await resolveMemberLocationIds(userId, organization.id!)
	if (scope !== null && !scope.includes(locationId)) {
		throw new Response('Forbidden', { status: 403 })
	}
	return { userId, organization, locationId, canChange }
}

async function stateFor(
	organizationId: string,
	locationId: string,
	now = new Date(),
) {
	const [location] = await db
		.select({
			name: OrganizationLocation.name,
			timezone: OrganizationLocation.timezone,
			isActive: OrganizationLocation.isActive,
			seasonPausedAt: OrganizationLocation.seasonPausedAt,
			seasonResumesAt: OrganizationLocation.seasonResumesAt,
		})
		.from(OrganizationLocation)
		.where(
			and(
				eq(OrganizationLocation.id, locationId),
				eq(OrganizationLocation.organizationId, organizationId),
			),
		)
		.limit(1)
	if (!location) throw new Response('Location not found', { status: 404 })
	const timeZone = location.timezone || 'UTC'
	const today = locationLocalClock(now.getTime(), timeZone).date
	const paused = isSeasonPaused(location, timeZone, now)
	const end = seasonPauseEndsAt(location, timeZone)
	return {
		name: location.name,
		isActive: location.isActive,
		paused,
		pausedSince: paused ? location.seasonPausedAt!.toISOString() : null,
		/** The date it reopens, or null for "until I resume" (nine months at most). */
		resumesOn:
			paused && location.seasonResumesAt && end
				? locationLocalClock(end.getTime(), timeZone).date
				: null,
		today,
		earliestResumeDate: earliestResumeDate(today),
	}
}

export async function loader({ request, params }: LoaderFunctionArgs) {
	const { organization, locationId, canChange } = await authorize(
		request,
		params,
		false,
	)
	return Response.json(
		{ ...(await stateFor(organization.id!, locationId)), canChange },
		{ headers: NO_STORE },
	)
}

const bodySchema = z.discriminatedUnion('intent', [
	z.object({
		intent: z.literal('pause'),
		/** `YYYY-MM-DD`, or empty for "until I resume". */
		resumeDate: z
			.string()
			.trim()
			.regex(/^(\d{4}-\d{2}-\d{2})?$/)
			.transform((value) => (value === '' ? null : value)),
	}),
	z.object({ intent: z.literal('resume') }),
])

export async function action({ request, params }: ActionFunctionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}
	const { userId, organization, locationId } = await authorize(
		request,
		params,
		true,
	)
	const parsed = bodySchema.safeParse(
		Object.fromEntries(await request.formData()),
	)
	if (!parsed.success) {
		return Response.json(
			{ error: 'invalid_request' },
			{ status: 400, headers: NO_STORE },
		)
	}
	const org = {
		id: organization.id!,
		slug: organization.slug!,
		dataRegion: organization.dataRegion ?? null,
	}
	const result =
		parsed.data.intent === 'pause'
			? await pauseSeason({
					organization: org,
					actorId: userId,
					locationId,
					resumeDate: parsed.data.resumeDate,
					request,
				})
			: await resumeSeason({
					organization: org,
					locationId,
					actorId: userId,
					automatic: false,
					request,
				})
	if (!result.ok) {
		return Response.json(
			{ error: result.error, bookings: result.bookings ?? null },
			{ status: SEASON_PAUSE_STATUS[result.error], headers: NO_STORE },
		)
	}
	return Response.json(
		{ ok: true, ...(await stateFor(org.id, locationId)) },
		{ headers: NO_STORE },
	)
}
