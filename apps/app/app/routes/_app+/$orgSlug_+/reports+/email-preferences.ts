import { requireUserId } from '@repo/auth'
import { data } from 'react-router'
import { z } from 'zod'
import { requireUserOrganization } from '#app/utils/organization/loader.server.ts'
import { setMemberReportEmail } from '#app/utils/reports/schedules.server.ts'
import { type Route } from './+types/email-preferences.ts'

const bodySchema = z.object({
	scheduleId: z.string().min(1),
	subscribed: z.boolean(),
})

/**
 * A member's own switch for one scheduled report's email (Settings,
 * Notifications, #121). A member can only change their own row; nothing here
 * reads a report.
 */
export async function action({ request, params }: Route.ActionArgs) {
	const userId = await requireUserId(request)
	const organization = await requireUserOrganization(request, params.orgSlug, {
		id: true,
	})
	const parsed = bodySchema.safeParse(await request.json().catch(() => null))
	if (!parsed.success) return data({ ok: false }, { status: 400 })
	const done = await setMemberReportEmail({
		userId,
		organizationId: organization.id,
		scheduleId: parsed.data.scheduleId,
		subscribed: parsed.data.subscribed,
	})
	return done ? data({ ok: true }) : data({ ok: false }, { status: 404 })
}
