import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import { runSeasonResume } from '#app/utils/location/season-pause.server.ts'
import { type Route } from './+types/jobs.season-resume.ts'

/**
 * Daily (#128): tells owners seven days before a season-paused location
 * reopens by itself, and reopens every location whose date has come (ordering
 * and booking return, billing restarts). Idempotent: a re-run sends and
 * changes nothing more.
 */
export async function action({ request }: Route.ActionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}

	await requireInternalCommandAuth(request)

	const result = await runSeasonResume()
	return Response.json({
		success: true,
		...result,
		timestamp: new Date().toISOString(),
	})
}
