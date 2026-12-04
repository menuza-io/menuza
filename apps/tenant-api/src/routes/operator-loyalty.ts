import {
	LOYALTY_MEMBERS_PAGE_SIZE,
	loyaltyEarnRequestSchema,
	loyaltyAdjustmentSchema,
	loyaltyProgramUpdateSchema,
} from '@repo/common/loyalty'
import { getTenantDb } from '@repo/tenant-db'
import { Hono } from 'hono'
import { listLoyaltyEarnSourceTypes } from '../services/loyalty-earn-sources.ts'
import {
	adjustPoints,
	earnFromSource,
	grantWelcomeBonus,
	listMembers,
	readMember,
	readProgram,
	saveProgram,
} from '../services/loyalty-service.ts'
import { authenticateOperator, requireOperatorClaim } from './operator.ts'

/**
 * `/operator/loyalty` (slices 1 and 2): the points program, earning rule and
 * ledger, read and
 * changed by the browser with a `customers`-area operator token (the App mints
 * it after `read:settings:any`, and with `canUpdate` only for
 * `update:settings:any`). Balances are customer data, so these answers are
 * `private, no-store`. The `customers` token is also minted by the Customers
 * page whatever the flag says, so these routes additionally need the
 * `loyalty: true` claim, which only the loyalty page loader signs after it
 * has checked `loyalty.enabled`. A plain customers token gets 401, like a token
 * of another area.
 */
export const loyaltyOperatorRoutes = new Hono()

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const ID = /^[A-Za-z0-9_-]{1,64}$/

async function authenticate(c: Parameters<typeof authenticateOperator>[0]) {
	try {
		const auth = await authenticateOperator(c, undefined, 'customers')
		if (auth.loyalty !== true) {
			return c.json({ error: 'Unauthorized' }, 401, NO_STORE)
		}
		return auth
	} catch (response) {
		return response as Response
	}
}

loyaltyOperatorRoutes.get('/program', async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const db = await getTenantDb(auth.orgId)
	return c.json({ program: await readProgram(db) }, 200, NO_STORE)
})

loyaltyOperatorRoutes.put('/program', async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied
	const parsed = loyaltyProgramUpdateSchema.safeParse(
		await c.req.json().catch(() => null),
	)
	if (!parsed.success) {
		return c.json({ error: 'invalid_request' }, 400, NO_STORE)
	}
	const db = await getTenantDb(auth.orgId)
	const program = await saveProgram(
		db,
		parsed.data,
		auth.sub ?? 'operator',
		Date.now(),
	)
	return c.json({ program }, 200, NO_STORE)
})

loyaltyOperatorRoutes.get('/members', async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const page = Math.min(
		10_000,
		Math.max(1, Number.parseInt(c.req.query('page') ?? '1', 10) || 1),
	)
	const search = (c.req.query('search') ?? '').slice(0, 100)
	const db = await getTenantDb(auth.orgId)
	const result = await listMembers(db, {
		search,
		page,
		limit: LOYALTY_MEMBERS_PAGE_SIZE,
	})
	return c.json(
		{ ...result, page, limit: LOYALTY_MEMBERS_PAGE_SIZE },
		200,
		NO_STORE,
	)
})

loyaltyOperatorRoutes.get('/members/:customerId', async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const customerId = c.req.param('customerId')
	if (!ID.test(customerId)) {
		return c.json({ error: 'invalid_request' }, 400, NO_STORE)
	}
	const db = await getTenantDb(auth.orgId)
	const result = await readMember(db, customerId)
	if (!result.ok) {
		return c.json({ error: result.code }, result.status, NO_STORE)
	}
	return c.json({ member: result.value }, 200, NO_STORE)
})

loyaltyOperatorRoutes.post('/members/:customerId/adjust', async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied
	const customerId = c.req.param('customerId')
	const parsed = loyaltyAdjustmentSchema.safeParse(
		await c.req.json().catch(() => null),
	)
	if (!ID.test(customerId) || !parsed.success) {
		return c.json({ error: 'invalid_request' }, 400, NO_STORE)
	}
	const db = await getTenantDb(auth.orgId)
	const result = await adjustPoints(db, {
		customerId,
		...parsed.data,
		actor: auth.sub ?? 'operator',
		now: Date.now(),
	})
	if (!result.ok) {
		return c.json({ error: result.code }, result.status, NO_STORE)
	}
	return c.json(result.value, result.value.replayed ? 200 : 201, NO_STORE)
})

loyaltyOperatorRoutes.post('/members/:customerId/welcome', async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied
	const customerId = c.req.param('customerId')
	if (!ID.test(customerId)) {
		return c.json({ error: 'invalid_request' }, 400, NO_STORE)
	}
	const db = await getTenantDb(auth.orgId)
	const result = await grantWelcomeBonus(db, { customerId, now: Date.now() })
	if (!result.ok) {
		return c.json({ error: result.code }, result.status, NO_STORE)
	}
	return c.json(result.value, result.value.replayed ? 200 : 201, NO_STORE)
})

loyaltyOperatorRoutes.get('/earn/sources', async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	return c.json({ sources: listLoyaltyEarnSourceTypes() }, 200, NO_STORE)
})

/**
 * An operator re-checks one finished event of a registered source (for
 * example after a fix). The body names the event only; the amount and the
 * customer are re-read from the source, never taken from the request.
 */
loyaltyOperatorRoutes.post('/earn', async (c) => {
	const auth = await authenticate(c)
	if (auth instanceof Response) return auth
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied
	const parsed = loyaltyEarnRequestSchema.safeParse(
		await c.req.json().catch(() => null),
	)
	if (!parsed.success) {
		return c.json({ error: 'invalid_request' }, 400, NO_STORE)
	}
	const db = await getTenantDb(auth.orgId)
	const result = await earnFromSource(db, { ...parsed.data, now: Date.now() })
	if (!result.ok) {
		return c.json({ error: result.code }, result.status, NO_STORE)
	}
	const earned = result.value.outcome === 'earned' && !result.value.replayed
	return c.json(result.value, earned ? 201 : 200, NO_STORE)
})
