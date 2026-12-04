import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
	DurableObject: class {
		constructor(
			public ctx: unknown,
			public env: unknown,
		) {}
	},
}))
vi.mock('./migrations.generated.ts', () => ({ durableSqliteMigrations: {} }))

const findActiveOrganizationById = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/origin.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	findActiveOrganizationById,
}))
vi.mock('../src/lib/secrets.ts', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	applyVarlockEnv: () => {},
	assertTenantApiSecrets: () => {},
}))

import worker from './index.ts'

const ORG = 'clw9x0a12000008l00test79'
const forward = vi.fn(async () => new Response('forwarded'))
const registry = { add: vi.fn(), remove: vi.fn(), list: vi.fn(async () => []) }
const env = {
	TENANT_API_RUNTIME: 'workers',
	TENANT_ORG: {
		idFromName: (name: string) => name,
		get: () => ({ fetch: forward }),
	},
	TENANT_REGISTRY: { idFromName: (name: string) => name, get: () => registry },
} as never
const ctx = { waitUntil: () => {} } as never

const get = (path: string) =>
	worker.fetch(new Request(`https://tenant.example.test${path}`), env, ctx)

// The signed CSV link in a report email is public until its token is checked,
// so no refusal in front of the token check may reveal which organization ids
// exist or where they live.
describe('public report CSV link at the edge', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('answers the same 404 for an unknown organization, another region and a malformed id', async () => {
		const cases: Array<[string, unknown]> = [
			[`/reports/csv/${ORG}?t=x`, null],
			[
				`/reports/csv/${ORG}?t=x`,
				{ id: ORG, hasProvisionedDb: true, dataRegion: 'ksa' },
			],
			[
				`/reports/csv/${ORG}?t=x`,
				{ id: ORG, hasProvisionedDb: false, dataRegion: 'us' },
			],
			['/reports/csv/not%20an%20id?t=x', null],
		]
		const bodies = new Set<string>()
		for (const [path, org] of cases) {
			findActiveOrganizationById.mockResolvedValue(org)
			const res = await get(path)
			expect(res.status, path).toBe(404)
			expect(res.headers.get('cache-control')).toContain('no-store')
			// The same hardening headers the app puts on a forwarded answer, so
			// the edge answer cannot be told apart from a bad token on a live org.
			expect(res.headers.get('x-content-type-options')).toBe('nosniff')
			expect(res.headers.get('cross-origin-resource-policy')).toBe(
				'cross-origin',
			)
			expect(res.headers.get('referrer-policy')).toBe('no-referrer')
			bodies.add(await res.text())
		}
		expect([...bodies]).toEqual(['Not found'])
		expect(forward).not.toHaveBeenCalled()
	})

	it('still forwards a link for an organization on this node', async () => {
		findActiveOrganizationById.mockResolvedValue({
			id: ORG,
			hasProvisionedDb: true,
			dataRegion: 'us',
		})
		const res = await get(`/reports/csv/${ORG}?t=x`)
		expect(await res.text()).toBe('forwarded')
	})
})
