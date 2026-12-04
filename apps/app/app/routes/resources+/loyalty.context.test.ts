import type * as DatabaseModule from '@repo/database'
import { RouterContextProvider } from 'react-router'
import { ENV } from 'varlock/env'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { drizzleTable, mockDb, resetMockDb } from '#tests/setup/drizzle-mock.ts'
import { loader } from './loyalty.context.ts'

const findOrg = vi.hoisted(() => vi.fn())
const enabled = vi.hoisted(() => vi.fn())

vi.mock('#app/utils/loyalty/access.server.ts', () => ({
	loyaltyEnabled: enabled,
}))

vi.mock('@repo/database', async (importOriginal) => {
	const actual = await importOriginal<typeof DatabaseModule>()
	return {
		...actual,
		db: { ...mockDb, query: { Organization: { findFirst: findOrg } } },
		Organization: drizzleTable,
		and: (...args: unknown[]) => args,
		eq: (...args: unknown[]) => args,
	}
})

const ORG_ID = 'clw9x0a12000008l00cafeorg1'

function args(orgId = ORG_ID, authorized = true) {
	const url = new URL('http://localhost:3001/resources/loyalty/context')
	url.searchParams.set('orgId', orgId)
	return {
		request: new Request(url, {
			headers: authorized
				? { Authorization: `Bearer ${ENV.INTERNAL_COMMAND_TOKEN}` }
				: {},
		}),
		params: {},
		context: new RouterContextProvider(),
		url,
		pattern: '/resources/loyalty/context',
	}
}

describe('loyalty flag context', () => {
	beforeEach(() => {
		resetMockDb()
		findOrg.mockReset().mockResolvedValue({ id: ORG_ID })
		enabled.mockReset().mockResolvedValue(true)
	})

	it('requires internal command authentication', async () => {
		const response = await loader(args(ORG_ID, false))
		expect(response.status).toBe(401)
		expect(findOrg).not.toHaveBeenCalled()
		expect(enabled).not.toHaveBeenCalled()
	})

	it('rejects malformed organization ids before touching the database', async () => {
		for (const bad of ['../x', 'a b', '']) {
			expect((await loader(args(bad))).status).toBe(400)
		}
		expect(findOrg).not.toHaveBeenCalled()
	})

	it('answers 404 for an unknown or inactive organization', async () => {
		findOrg.mockResolvedValue(undefined)
		expect((await loader(args())).status).toBe(404)
		expect(enabled).not.toHaveBeenCalled()
	})

	it('reports the flag as a boolean only', async () => {
		const on = await loader(args())
		expect(await on.json()).toEqual({ orgId: ORG_ID, enabled: true })
		enabled.mockResolvedValue(false)
		const off = await loader(args())
		expect(await off.json()).toEqual({ orgId: ORG_ID, enabled: false })
		expect(off.headers.get('Cache-Control')).toBe('private, no-store')
	})
})
