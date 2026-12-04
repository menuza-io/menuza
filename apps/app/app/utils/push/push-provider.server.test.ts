import { describe, expect, it, vi } from 'vitest'
import {
	ExpoOperatorPushProvider,
	type OperatorPushMessage,
} from './push-provider.server.ts'

const message = (id: string): OperatorPushMessage => ({
	token: `ExponentPushToken[${id}-xxxxxxxx]`,
	title: 'Title',
	body: 'Body',
	data: { kind: 'k', url: '/x', notificationId: id },
	messageId: id,
})

function reply(body: unknown, ok = true) {
	return vi.fn(
		async () => new Response(JSON.stringify(body), { status: ok ? 200 : 500 }),
	)
}

describe('ExpoOperatorPushProvider', () => {
	it('maps tickets, including DeviceNotRegistered', async () => {
		const fetchImpl = reply({
			data: [
				{ status: 'ok', id: 'T1' },
				{ status: 'error', details: { error: 'DeviceNotRegistered' } },
				{ status: 'error', details: { error: 'MessageTooBig' } },
			],
		})
		const provider = new ExpoOperatorPushProvider({
			accessToken: 'secret',
			fetchImpl,
		})
		const out = await provider.send([message('a'), message('b'), message('c')])
		expect(out).toEqual([
			{ messageId: 'a', status: 'ok', ticketId: 'T1' },
			{ messageId: 'b', status: 'invalid_token' },
			{
				messageId: 'c',
				status: 'error',
				code: 'MessageTooBig',
				retryable: false,
			},
		])
		const init = (fetchImpl.mock.calls[0] as any)[1] as RequestInit
		expect((init.headers as Record<string, string>).Authorization).toBe(
			'Bearer secret',
		)
		expect(init.redirect).toBe('manual')
	})

	it('reports provider_unreachable on an HTTP failure', async () => {
		const provider = new ExpoOperatorPushProvider({
			fetchImpl: reply({}, false),
		})
		expect(await provider.send([message('a')])).toEqual([
			{
				messageId: 'a',
				status: 'error',
				code: 'http_500',
				retryable: true,
			},
		])
	})

	it('does not retry a 4xx and treats a malformed body as unreachable', async () => {
		const bad = new ExpoOperatorPushProvider({
			fetchImpl: vi.fn(async () => new Response('{}', { status: 400 })),
		})
		expect(await bad.send([message('a')])).toEqual([
			{ messageId: 'a', status: 'error', code: 'http_400', retryable: false },
		])
		const odd = new ExpoOperatorPushProvider({
			fetchImpl: reply({ errors: [{ code: 'X' }] }),
		})
		expect(await odd.send([message('a')])).toEqual([
			{
				messageId: 'a',
				status: 'error',
				code: 'provider_unreachable',
				retryable: true,
			},
		])
	})

	it('batches by 100', async () => {
		const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
			const n = (JSON.parse(String(init?.body)) as unknown[]).length
			return new Response(
				JSON.stringify({
					data: Array.from({ length: n }, (_, i) => ({
						status: 'ok',
						id: `t${i}`,
					})),
				}),
			)
		})
		const provider = new ExpoOperatorPushProvider({ fetchImpl })
		await provider.send(Array.from({ length: 150 }, (_, i) => message(`m${i}`)))
		expect(fetchImpl).toHaveBeenCalledTimes(2)
	})
})

describe('ExpoOperatorPushProvider receipts', () => {
	it('maps receipts and skips a failed request', async () => {
		const ok = new ExpoOperatorPushProvider({
			fetchImpl: reply({
				data: {
					A: { status: 'ok' },
					B: { status: 'error', details: { error: 'DeviceNotRegistered' } },
					C: { status: 'error', details: { error: 'MessageTooBig' } },
				},
			}),
		})
		expect(await ok.receipts(['A', 'B', 'C'])).toEqual([
			{ ticketId: 'A', status: 'delivered' },
			{ ticketId: 'B', status: 'invalid_token' },
			{ ticketId: 'C', status: 'error' },
		])
		const down = new ExpoOperatorPushProvider({ fetchImpl: reply({}, false) })
		expect(await down.receipts(['A'])).toEqual([])
	})
})
