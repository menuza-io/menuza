import { AppVersionPolicy, db } from '@repo/database'
import { describe, expect, it } from 'vitest'
import { loader } from './app-version.ts'

async function ask(query: string, headers: Record<string, string> = {}) {
	return loader({
		request: new Request(
			`http://localhost:3000/resources/app-version?${query}`,
			{
				headers: {
					'x-forwarded-for': `203.0.113.${Math.floor(Math.random() * 200)}`,
					...headers,
				},
			},
		),
		params: {},
		context: {} as never,
	} as never)
}

async function setPolicy(
	app: 'operator' | 'customer',
	platform: 'ios' | 'android',
	values: Partial<typeof AppVersionPolicy.$inferInsert>,
) {
	await db.insert(AppVersionPolicy).values({ app, platform, ...values })
}

describe('GET /resources/app-version (#299)', () => {
	it('answers the policy for an app and platform, cached, with no personal data', async () => {
		// The unique row per app and platform: clean up what an earlier test left.
		await db.delete(AppVersionPolicy)
		await setPolicy('operator', 'ios', {
			recommendedVersion: '2.1.0',
			minimumVersion: '2.0.0',
			message: 'Fixes order alerts.',
			storeUrl: 'https://apps.apple.com/app/id1',
		})
		const response = await ask('app=operator&platform=ios')
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({
			app: 'operator',
			platform: 'ios',
			recommendedVersion: '2.1.0',
			minimumVersion: '2.0.0',
			message: 'Fixes order alerts.',
			storeUrl: 'https://apps.apple.com/app/id1',
		})
		expect(response.headers.get('Cache-Control')).toBe(
			'public, max-age=300, s-maxage=300',
		)
		// Nothing about the caller: no cookie is set or read.
		expect(response.headers.get('Set-Cookie')).toBeNull()
		const withCookie = await ask('app=operator&platform=ios', {
			Cookie: 'en_session=abc',
		})
		expect(await withCookie.json()).toMatchObject({ minimumVersion: '2.0.0' })
	})

	it('asks for nothing when no policy is set', async () => {
		await db.delete(AppVersionPolicy)
		const response = await ask('app=customer&platform=android')
		expect(await response.json()).toEqual({
			app: 'customer',
			platform: 'android',
			recommendedVersion: null,
			minimumVersion: null,
			message: null,
			storeUrl: null,
		})
	})

	it('refuses a query it does not understand', async () => {
		expect((await ask('app=web&platform=ios')).status).toBe(400)
		expect((await ask('app=operator')).status).toBe(400)
	})
})
