import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import { runModuleDowngrades } from '#app/utils/modules/downgrades.server.ts'
import { getStripeProducts } from '#app/utils/payments.server.ts'
import { type Route } from './+types/jobs.module-downgrades.ts'

/**
 * Daily (#127): refreshes each subscribed organization's plan modules, starts
 * the 30-day read-only window for a module its plan no longer includes, and
 * switches off modules whose window ended. Idempotent; never deletes data.
 */
export async function action({ request }: Route.ActionArgs) {
	if (request.method !== 'POST') {
		return new Response('Method Not Allowed', { status: 405 })
	}

	await requireInternalCommandAuth(request)

	let products: Awaited<ReturnType<typeof getStripeProducts>> | null = null
	try {
		products = await getStripeProducts()
	} catch (error) {
		console.error('Module downgrades: could not read plan products', error)
	}
	const result = await runModuleDowngrades({ products })
	return Response.json({
		success: true,
		...result,
		timestamp: new Date().toISOString(),
	})
}
