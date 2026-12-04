import { and, db, eq, Organization } from '@repo/database'
import { TENANT_ORG_ID_PATTERN } from '@repo/tenant-db'
import { type LoaderFunctionArgs } from 'react-router'
import { z } from 'zod'
import { requireInternalCommandAuth } from '#app/utils/internal-command-auth.server.ts'
import { loyaltyEnabled } from '#app/utils/loyalty/access.server.ts'

/**
 * Internal answer to one question for the regional customer wallet: is
 * `loyalty.enabled` on for this organization? tenant-api cannot read the
 * control plane and a customer token is minted at sign-in, long before any
 * flag change, so the wallet routes ask here (cached for a minute there).
 * Authenticated with `INTERNAL_COMMAND_TOKEN`; only a boolean leaves.
 */

const querySchema = z.object({ orgId: z.string().regex(TENANT_ORG_ID_PATTERN) })

export type LoyaltyContextResponse = { orgId: string; enabled: boolean }

export async function loader({ request }: LoaderFunctionArgs) {
	try {
		await requireInternalCommandAuth(request)
	} catch (error) {
		if (error instanceof Response && error.status === 401) return error
		throw error
	}
	const parsed = querySchema.safeParse(
		Object.fromEntries(new URL(request.url).searchParams),
	)
	if (!parsed.success) {
		return Response.json({ error: 'Invalid parameters' }, { status: 400 })
	}
	const org = await db.query.Organization.findFirst({
		where: and(
			eq(Organization.id, parsed.data.orgId),
			eq(Organization.active, true),
			eq(Organization.hasProvisionedDb, true),
		),
		columns: { id: true },
	})
	if (!org) {
		return Response.json({ error: 'Organization not found' }, { status: 404 })
	}
	const response: LoyaltyContextResponse = {
		orgId: org.id,
		enabled: await loyaltyEnabled(org.id),
	}
	return Response.json(response, {
		headers: { 'Cache-Control': 'private, no-store' },
	})
}
