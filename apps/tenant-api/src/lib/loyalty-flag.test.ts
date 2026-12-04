import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isLoyaltyEnabled, resetLoyaltyFlagCache } from './loyalty-flag.ts'
import { syncEnvFromProcess } from './secrets.ts'

const ORG = 'clw9x0a12000008l00test41'
const fetchApp = vi.hoisted(() => vi.fn())
vi.mock('./app-service.ts', () => ({ fetchApp }))

const answer = (enabled: boolean, orgId = ORG) =>
	new Response(JSON.stringify({ orgId, enabled }), { status: 200 })

describe('loyalty flag lookup', () => {
	beforeEach(() => {
		process.env.APP_URL = 'https://app.example.test'
		process.env.INTERNAL_COMMAND_TOKEN = 'internal-command-token-123456'
		syncEnvFromProcess()
		resetLoyaltyFlagCache()
		fetchApp.mockReset()
	})
	afterEach(() => {
		delete process.env.APP_URL
		delete process.env.INTERNAL_COMMAND_TOKEN
	})

	it('asks the App with the internal token and caches for a minute', async () => {
		fetchApp.mockResolvedValue(answer(true))
		expect(await isLoyaltyEnabled(ORG, 1_000)).toBe(true)
		expect(await isLoyaltyEnabled(ORG, 30_000)).toBe(true)
		expect(fetchApp).toHaveBeenCalledTimes(1)
		const [url, init] = fetchApp.mock.calls[0]!
		expect(String(url)).toContain(`/resources/loyalty/context?orgId=${ORG}`)
		expect(init.headers.Authorization).toBe(
			'Bearer internal-command-token-123456',
		)
		fetchApp.mockResolvedValue(answer(false))
		expect(await isLoyaltyEnabled(ORG, 62_000)).toBe(false)
	})

	it('fails closed when the App cannot say, and uses a recent value meanwhile', async () => {
		fetchApp.mockRejectedValue(new Error('down'))
		expect(await isLoyaltyEnabled(ORG, 1_000)).toBeNull()
		fetchApp.mockResolvedValue(answer(true))
		expect(await isLoyaltyEnabled(ORG, 20_000)).toBe(true)
		fetchApp.mockRejectedValue(new Error('down'))
		expect(await isLoyaltyEnabled(ORG, 100_000)).toBe(true)
		expect(await isLoyaltyEnabled(ORG, 400_000)).toBeNull()
	})

	it('shares one App call between concurrent lookups', async () => {
		let release: (response: Response) => void = () => {}
		fetchApp.mockReturnValue(
			new Promise<Response>((resolve) => {
				release = resolve
			}),
		)
		const lookups = Promise.all([
			isLoyaltyEnabled(ORG, 1_000),
			isLoyaltyEnabled(ORG, 1_000),
			isLoyaltyEnabled(ORG, 1_000),
		])
		release(answer(true))
		expect(await lookups).toEqual([true, true, true])
		expect(fetchApp).toHaveBeenCalledTimes(1)
	})

	it('rejects a malformed answer or one for another organization', async () => {
		fetchApp.mockResolvedValue(answer(true, 'clw9x0a12000008l00other99'))
		expect(await isLoyaltyEnabled(ORG)).toBeNull()
		resetLoyaltyFlagCache()
		fetchApp.mockResolvedValue(new Response('{"enabled":"yes"}'))
		expect(await isLoyaltyEnabled(ORG)).toBeNull()
		resetLoyaltyFlagCache()
		fetchApp.mockResolvedValue(new Response('no', { status: 500 }))
		expect(await isLoyaltyEnabled(ORG)).toBeNull()
	})
})
