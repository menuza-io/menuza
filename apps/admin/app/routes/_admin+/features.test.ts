import { randomUUID } from 'node:crypto'
import {
	authSessionStorage,
	getSessionExpirationDate,
	sessionKey,
} from '@repo/auth'
import {
	ConfigFlag,
	db,
	eq,
	FeatureDefinition,
	FeatureRequest,
	LabsOptIn,
	Organization,
	Role,
	Session,
	User,
	_RoleToUser,
} from '@repo/database'
import { RouterContextProvider } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const notify = vi.hoisted(() => ({
	requesters: vi.fn(),
	withdrawn: vi.fn(),
}))
vi.mock('#app/utils/feature-notify.server.ts', () => ({
	notifyFeatureRequesters: notify.requesters,
	notifyLabsWithdrawn: notify.withdrawn,
}))

const { action: featuresAction, loader } = await import('./features.tsx')
const { action: flagsAction } = await import('./feature-flags.tsx')

const KEY = 'ordering.admin_route_preview'

async function admin() {
	const id = randomUUID()
	const [user] = await db
		.insert(User)
		.values({ username: id, email: `${id}@example.com` })
		.returning()
	await db
		.insert(Role)
		.values({ name: 'admin', description: 'admin role' })
		.onConflictDoNothing()
	const role = await db.query.Role.findFirst({ where: eq(Role.name, 'admin') })
	await db.insert(_RoleToUser).values({ A: role!.id, B: user!.id })
	const [session] = await db
		.insert(Session)
		.values({ userId: user!.id, expirationDate: getSessionExpirationDate() })
		.returning()
	const authSession = await authSessionStorage.getSession()
	authSession.set(sessionKey, session!.id)
	return authSessionStorage.commitSession(authSession)
}

function call<T extends (...args: never[]) => unknown>(
	handler: T,
	cookie: string,
	path: string,
	body?: Record<string, string>,
) {
	const url = `http://localhost:3004${path}`
	return handler({
		request: new Request(url, {
			method: body ? 'POST' : 'GET',
			headers: { Cookie: cookie },
			body: body ? new URLSearchParams(body) : undefined,
		}),
		params: {},
		context: new RouterContextProvider(),
		url: new URL(url),
		pattern: path,
	} as never) as Promise<any>
}

async function makeOrg() {
	const id = randomUUID()
	await db.insert(Organization).values({
		id,
		name: `Org ${id.slice(0, 6)}`,
		slug: `org-${id.slice(0, 8)}`,
	})
	return id
}

describe('Admin features page (#322, #323)', () => {
	beforeEach(async () => {
		notify.requesters
			.mockReset()
			.mockResolvedValue({ status: 'answered', notified: 2, stillClosed: 1 })
		notify.withdrawn
			.mockReset()
			.mockResolvedValue({ status: 'answered', notified: 1 })
		await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, KEY))
		await db.delete(ConfigFlag).where(eq(ConfigFlag.key, KEY))
	})

	it('only an admin can open or change it', async () => {
		await expect(
			featuresAction({
				request: new Request('http://localhost:3004/features', {
					method: 'POST',
					body: new URLSearchParams({ intent: 'save' }),
				}),
				params: {},
				context: new RouterContextProvider(),
			} as never),
		).rejects.toBeInstanceOf(Response)
	})

	it('saves markers, refuses an unsafe Labs flag, and lists them', async () => {
		const cookie = await admin()
		const ok = await call(featuresAction, cookie, '/features', {
			intent: 'save',
			key: KEY,
			title: 'Route preview',
			labs: 'on',
			labsScope: 'organization',
			announced: 'on',
		})
		expect(ok.status).toBe(200)
		const refused = await call(featuresAction, cookie, '/features', {
			intent: 'save',
			key: 'billing.annual_discount',
			title: 'Per location',
			labs: 'on',
		})
		expect(refused.status).toBe(403)
		const page = await call(loader, cookie, '/features')
		expect(page.definitions.map((d: any) => d.key)).toContain(KEY)
		expect(page.definitions.map((d: any) => d.key)).not.toContain(
			'billing.annual_discount',
		)
	})

	it('"Notify requesters" asks the App to tell them and reports the counts', async () => {
		const cookie = await admin()
		const response = await call(featuresAction, cookie, '/features', {
			intent: 'notify',
			key: KEY,
		})
		expect(notify.requesters).toHaveBeenCalledWith(KEY)
		expect(await response.json()).toMatchObject({
			ok: true,
			notice: { status: 'answered', notified: 2, stillClosed: 1 },
		})
	})

	it('withdrawing a preview turns it off, keeps the opt-in rows and tells the organizations', async () => {
		const cookie = await admin()
		await call(featuresAction, cookie, '/features', {
			intent: 'save',
			key: KEY,
			title: 'Route preview',
			labs: 'on',
		})
		const orgId = await makeOrg()
		await db.insert(ConfigFlag).values({
			key: KEY,
			value: true,
			level: 'organization',
			organizationId: orgId,
		})
		await db
			.insert(LabsOptIn)
			.values({ organizationId: orgId, flagKey: KEY, enabled: true })
		const response = await call(featuresAction, cookie, '/features', {
			intent: 'withdraw',
			key: KEY,
			notice: 'We ended it.',
		})
		expect(await response.json()).toMatchObject({ ok: true, withdrawn: 1 })
		expect(notify.withdrawn).toHaveBeenCalledWith(KEY, [orgId])
		expect(
			await db.select().from(ConfigFlag).where(eq(ConfigFlag.key, KEY)),
		).toEqual([])
		expect(
			await db
				.select()
				.from(LabsOptIn)
				.where(eq(LabsOptIn.organizationId, orgId)),
		).toHaveLength(1)
		await db.delete(Organization).where(eq(Organization.id, orgId))
	})

	it('turning a flag on for an organization that asked tells it, once, through the App', async () => {
		const cookie = await admin()
		const orgId = await makeOrg()
		await db
			.insert(FeatureRequest)
			.values({ organizationId: orgId, featureKey: KEY })
		const response = await call(flagsAction, cookie, '/feature-flags', {
			_action: 'create',
			key: KEY,
			level: 'organization',
			organizationId: orgId,
			type: 'boolean',
			value: 'on',
		})
		expect(response.status).toBe(200)
		expect(notify.requesters).toHaveBeenCalledWith(KEY, orgId)
		// A flag nobody asked for tells nobody.
		notify.requesters.mockClear()
		await call(flagsAction, cookie, '/feature-flags', {
			_action: 'create',
			key: `${KEY}.other`,
			level: 'organization',
			organizationId: orgId,
			type: 'boolean',
			value: 'on',
		})
		expect(notify.requesters).not.toHaveBeenCalled()
		await db.delete(Organization).where(eq(Organization.id, orgId))
	})
})
