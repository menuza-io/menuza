import { db, eq, OperatorPushDevice } from '@repo/database'
import { describe, expect, it } from 'vitest'
import { createTokenPair } from '#app/utils/jwt.server.ts'
import {
	MockOperatorPushProvider,
	setOperatorPushProvider,
	getOperatorPushProvider,
} from '#app/utils/push/push-provider.server.ts'
import { createTestUser } from '#tests/test-utils.ts'
import { action, loader } from './push.devices.ts'

async function signIn() {
	const user = await createTestUser()
	const tokens = await createTokenPair(
		{ id: user.id, email: user.email, username: user.username },
		{ userAgent: 'test-agent', ip: '127.0.0.1' },
	)
	return { user, auth: `Bearer ${tokens.accessToken}` }
}

function req(method: string, auth: string | null, body?: unknown) {
	return new Request('http://localhost:3000/api/push/devices', {
		method,
		headers: {
			'Content-Type': 'application/json',
			...(auth ? { Authorization: auth } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	})
}

type JsonResponse = Omit<Response, 'json'> & { json(): Promise<any> }
const call = (
	fn: typeof action | typeof loader,
	request: Request,
): Promise<JsonResponse> =>
	fn({ request, params: {}, context: {} } as any) as Promise<JsonResponse>

let counter = 0
const token = () => `ExponentPushToken[test-token-${Date.now()}-${counter++}]`

describe('api/push/devices', () => {
	it('refuses a request without a bearer token', async () => {
		expect((await call(loader, req('GET', null))).status).toBe(401)
		expect(
			(await call(action, req('POST', null, { token: token() }))).status,
		).toBe(401)
	})

	it('registers, lists and removes a device', async () => {
		const { user, auth } = await signIn()
		const t = token()
		const created = await call(
			action,
			req('POST', auth, { token: t, platform: 'ios', deviceName: 'Phone' }),
		)
		expect(created.status).toBe(200)
		const { data } = await created.json()

		const listed = await (await call(loader, req('GET', auth))).json()
		expect(listed.data.devices).toHaveLength(1)
		expect(listed.data.devices[0]).not.toHaveProperty('token')
		expect(listed.data.devices[0].id).toBe(data.deviceId)

		const removed = await (
			await call(action, req('DELETE', auth, { deviceId: data.deviceId }))
		).json()
		expect(removed.data.removed).toBe(1)
		const left = await db
			.select()
			.from(OperatorPushDevice)
			.where(eq(OperatorPushDevice.userId, user.id))
		expect(left).toHaveLength(0)
	})

	it('re-registering the same token is idempotent', async () => {
		const { auth } = await signIn()
		const t = token()
		const a = await (
			await call(action, req('POST', auth, { token: t, platform: 'android' }))
		).json()
		const b = await (
			await call(action, req('POST', auth, { token: t, platform: 'android' }))
		).json()
		expect(b.data.deviceId).toBe(a.data.deviceId)
	})

	it('moves a token to the member who signs in on that phone', async () => {
		const first = await signIn()
		const second = await signIn()
		const t = token()
		await call(action, req('POST', first.auth, { token: t, platform: 'ios' }))
		await call(action, req('POST', second.auth, { token: t, platform: 'ios' }))
		const firstList = await (await call(loader, req('GET', first.auth))).json()
		const secondList = await (
			await call(loader, req('GET', second.auth))
		).json()
		expect(firstList.data.devices).toHaveLength(0)
		expect(secondList.data.devices).toHaveLength(1)
	})

	it("cannot remove another member's device", async () => {
		const owner = await signIn()
		const other = await signIn()
		const t = token()
		await call(action, req('POST', owner.auth, { token: t, platform: 'ios' }))
		const removed = await (
			await call(action, req('DELETE', other.auth, { token: t }))
		).json()
		expect(removed.data.removed).toBe(0)
		const list = await (await call(loader, req('GET', owner.auth))).json()
		expect(list.data.devices).toHaveLength(1)
	})

	it('rejects a malformed token and unknown fields', async () => {
		const { auth } = await signIn()
		expect(
			(
				await call(
					action,
					req('POST', auth, { token: 'not-a-token', platform: 'ios' }),
				)
			).status,
		).toBe(400)
		expect(
			(
				await call(
					action,
					req('POST', auth, { token: token(), platform: 'ios', userId: 'x' }),
				)
			).status,
		).toBe(400)
	})

	it('keeps at most ten devices per member, dropping the oldest', async () => {
		const { auth } = await signIn()
		for (let i = 0; i < 12; i++) {
			await call(
				action,
				req('POST', auth, { token: token(), platform: 'android' }),
			)
		}
		const list = await (await call(loader, req('GET', auth))).json()
		expect(list.data.devices).toHaveLength(10)
	})

	it('removes by query string and requires exactly one identifier', async () => {
		const { auth } = await signIn()
		const t = token()
		await call(action, req('POST', auth, { token: t, platform: 'ios' }))
		const bad = await call(
			action,
			req('DELETE', auth, { token: t, deviceId: 'x' }),
		)
		expect(bad.status).toBe(400)
		const url = `http://localhost:3000/api/push/devices?token=${encodeURIComponent(t)}`
		const res = await call(
			action,
			new Request(url, { method: 'DELETE', headers: { Authorization: auth } }),
		)
		expect((await res.json()).data.removed).toBe(1)
	})

	it('refuses an oversized body and normalizes the locale', async () => {
		const { auth } = await signIn()
		const big = await call(
			action,
			req('POST', auth, {
				token: token(),
				platform: 'ios',
				deviceName: 'x'.repeat(9000),
			}),
		)
		expect(big.status).toBe(400)
		const t = token()
		await call(
			action,
			req('POST', auth, { token: t, platform: 'ios', locale: 'ar-SA' }),
		)
		const [row] = await db
			.select()
			.from(OperatorPushDevice)
			.where(eq(OperatorPushDevice.token, t))
		expect(row?.locale).toBe('ar')
	})

	it('answers 405 for other methods', async () => {
		const { auth } = await signIn()
		expect((await call(action, req('PUT', auth, {}))).status).toBe(405)
	})
})

describe('operator push provider', () => {
	it('the mock records messages and flags invalid tokens', async () => {
		const mock = new MockOperatorPushProvider()
		mock.invalidTokens.add('bad')
		setOperatorPushProvider(mock)
		const tickets = await getOperatorPushProvider().send([
			{
				token: 'good',
				title: 't',
				body: 'b',
				data: { kind: 'k', url: null, notificationId: 'n' },
				messageId: 'm1',
			},
			{
				token: 'bad',
				title: 't',
				body: 'b',
				data: { kind: 'k', url: null, notificationId: 'n' },
				messageId: 'm2',
			},
		])
		setOperatorPushProvider(null)
		expect(tickets.map((t) => t.status)).toEqual(['ok', 'invalid_token'])
		expect(mock.sent).toHaveLength(2)
	})
})
