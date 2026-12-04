/**
 * #299, Admin: the recommended and minimum version of each app and platform.
 */
import { randomUUID } from 'node:crypto'
import {
	authSessionStorage,
	getSessionExpirationDate,
	sessionKey,
} from '@repo/auth'
import {
	AppVersionPolicy,
	db,
	Role,
	Session,
	User,
	_RoleToUser,
	eq,
} from '@repo/database'
import { beforeEach, describe, expect, it } from 'vitest'
import {
	action,
	listAppVersionPolicies,
	loader,
	saveAppVersionPolicy,
} from './app-versions.server.ts'

beforeEach(async () => {
	await db.delete(AppVersionPolicy)
})

async function adminCookie() {
	const id = randomUUID()
	const [admin] = await db
		.insert(User)
		.values({
			username: `admin-${id.slice(0, 8)}`,
			email: `admin-${id}@example.com`,
			name: 'Platform admin',
		})
		.returning()
	await db
		.insert(Role)
		.values({ name: 'admin', description: 'admin role' })
		.onConflictDoNothing()
	const role = await db.query.Role.findFirst({ where: eq(Role.name, 'admin') })
	await db.insert(_RoleToUser).values({ A: role!.id, B: admin!.id })
	const [session] = await db
		.insert(Session)
		.values({ userId: admin!.id, expirationDate: getSessionExpirationDate() })
		.returning()
	const authSession = await authSessionStorage.getSession()
	authSession.set(sessionKey, session!.id)
	return {
		admin: admin!,
		cookie: await authSessionStorage.commitSession(authSession),
	}
}

function form(values: Record<string, string>) {
	const data = new FormData()
	for (const [key, value] of Object.entries(values)) data.set(key, value)
	return data
}

describe('Admin app versions (#299)', () => {
	it('lists one row per app and platform, blank until set', async () => {
		const rows = await listAppVersionPolicies()
		expect(rows.map((row) => `${row.app}:${row.platform}`)).toEqual([
			'operator:ios',
			'operator:android',
			'customer:ios',
			'customer:android',
		])
		expect(rows.every((row) => row.minimumVersion === '')).toBe(true)
	})

	it('saves a policy and updates it in place, one row per app and platform', async () => {
		const { admin } = await adminCookie()
		const first = await saveAppVersionPolicy({
			adminUserId: admin.id,
			form: form({
				app: 'operator',
				platform: 'ios',
				recommendedVersion: '2.1.0',
				minimumVersion: '2.0.0',
				message: 'Fixes order alerts.',
				storeUrl: 'https://apps.apple.com/app/id1',
			}),
		})
		expect(first.ok).toBe(true)
		await saveAppVersionPolicy({
			adminUserId: admin.id,
			form: form({
				app: 'operator',
				platform: 'ios',
				recommendedVersion: '2.2.0',
				minimumVersion: '',
				message: '',
				storeUrl: '',
			}),
		})
		const rows = await db.select().from(AppVersionPolicy)
		expect(rows).toHaveLength(1)
		expect(rows[0]).toMatchObject({
			app: 'operator',
			platform: 'ios',
			recommendedVersion: '2.2.0',
			minimumVersion: null,
			message: null,
			storeUrl: null,
			updatedById: admin.id,
		})
	})

	it('refuses a minimum above the recommended version, a bad version and a non-https store link, saving nothing', async () => {
		const { admin } = await adminCookie()
		const result = await saveAppVersionPolicy({
			adminUserId: admin.id,
			form: form({
				app: 'customer',
				platform: 'android',
				recommendedVersion: '1.0.0',
				minimumVersion: '2.0.0',
			}),
		})
		expect(result).toMatchObject({ ok: false })
		const bad = await saveAppVersionPolicy({
			adminUserId: admin.id,
			form: form({
				app: 'customer',
				platform: 'android',
				minimumVersion: 'two',
				storeUrl: 'http://x.test',
			}),
		})
		expect(bad.ok).toBe(false)
		if (!bad.ok) {
			expect(Object.keys(bad.errors).sort()).toEqual([
				'minimumVersion',
				'storeUrl',
			])
		}
		expect(await db.select().from(AppVersionPolicy)).toHaveLength(0)
	})

	it('only an admin can read or change the policy', async () => {
		const request = new Request('http://admin.test/app-versions')
		await expect(
			loader({ request, params: {}, context: {} } as never),
		).rejects.toBeDefined()
		await expect(
			action({
				request: new Request('http://admin.test/app-versions', {
					method: 'POST',
					body: form({
						app: 'operator',
						platform: 'ios',
						minimumVersion: '9.0.0',
					}),
				}),
				params: {},
				context: {},
			} as never),
		).rejects.toBeDefined()
		expect(await db.select().from(AppVersionPolicy)).toHaveLength(0)
	})

	it('through the route: an admin saves, a bad form answers 400 with the field errors', async () => {
		const { cookie } = await adminCookie()
		const post = (values: Record<string, string>) =>
			action({
				request: new Request('http://admin.test/app-versions', {
					method: 'POST',
					headers: { cookie },
					body: form(values),
				}),
				params: {},
				context: {},
			} as never) as Promise<Response>
		const ok = await post({
			app: 'customer',
			platform: 'ios',
			minimumVersion: '1.4.0',
		})
		expect(await ok.json()).toMatchObject({
			status: 'success',
			app: 'customer',
		})
		const bad = await post({
			app: 'customer',
			platform: 'ios',
			minimumVersion: 'x',
		})
		expect(bad.status).toBe(400)
		const badBody = (await bad.json()) as { errors: Record<string, string> }
		expect(badBody.errors.minimumVersion).toBeDefined()
	})
})
