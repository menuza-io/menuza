import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	createUpdateController,
	fallbackStoreUrl,
	fetchAppVersionPolicy,
} from './app-update.ts'
import { type AppVersionResponse } from './app-version.ts'

const policy = (
	over: Partial<AppVersionResponse> = {},
): AppVersionResponse => ({
	app: 'operator',
	platform: 'ios',
	recommendedVersion: '2.1.0',
	minimumVersion: '2.0.0',
	message: 'Fixes order alerts.',
	storeUrl: 'https://apps.apple.com/app/id1',
	...over,
})

function controller(
	version: string,
	fetchPolicy: () => Promise<AppVersionResponse | null>,
	clock = { now: 1_000_000 },
) {
	return {
		clock,
		controller: createUpdateController({
			currentVersion: version,
			fetchPolicy,
			now: () => clock.now,
			fallbackStoreUrl:
				'https://play.google.com/store/apps/details?id=com.example.mobile',
		}),
	}
}

describe('createUpdateController (#299)', () => {
	it('a build below the minimum is blocked, with the store link', async () => {
		const { controller: c } = controller('1.9.0', async () => policy())
		expect(c.getSnapshot().state.kind).toBe('none') // nothing before the first answer
		await c.check('start')
		expect(c.getSnapshot()).toMatchObject({
			state: { kind: 'required', message: 'Fixes order alerts.' },
			storeUrl: 'https://apps.apple.com/app/id1',
			deferred: false,
		})
	})

	it('a build below the recommended version gets a banner that can be dismissed', async () => {
		const { controller: c } = controller('2.0.5', async () => policy())
		await c.check('start')
		expect(c.getSnapshot().state.kind).toBe('available')
		c.dismiss()
		expect(c.getSnapshot().state.kind).toBe('none')
	})

	it('a dismissed banner stays dismissed for an equivalent version spelling', async () => {
		let current = policy({ recommendedVersion: '2.1' })
		const { controller: c, clock } = controller('2.0.5', async () => current)
		await c.check('start')
		c.dismiss()
		current = policy({ recommendedVersion: '2.1.0' })
		clock.now += 11 * 60_000
		await c.check('resume')
		expect(c.getSnapshot().state.kind).toBe('none')
	})

	it('a fetch that throws at once does not stop later checks', async () => {
		let calls = 0
		const { controller: c, clock } = controller('2.0.5', () => {
			calls += 1
			if (calls === 1) throw new Error('boom')
			return Promise.resolve(policy())
		})
		await c.check('start')
		clock.now += 11 * 60_000
		await c.check('resume')
		expect(calls).toBe(2)
		expect(c.getSnapshot().state.kind).toBe('available')
	})

	it('a dismissed banner returns when the recommended version moves on', async () => {
		let current = policy()
		const { controller: c, clock } = controller('2.0.5', async () => current)
		await c.check('start')
		c.dismiss()
		current = policy({ recommendedVersion: '2.2.0' })
		clock.now += 11 * 60_000
		await c.check('resume')
		expect(c.getSnapshot().state.kind).toBe('available')
	})

	it('no connection means no prompt and no block', async () => {
		const { controller: c } = controller('1.0.0', async () => null)
		await c.check('start')
		expect(c.getSnapshot().state).toEqual({ kind: 'none' })
	})

	it('an up-to-date build sees nothing', async () => {
		const { controller: c } = controller('2.1.0', async () => policy())
		await c.check('start')
		expect(c.getSnapshot().state.kind).toBe('none')
	})

	it('a failed check keeps what was already known and retries on the next resume', async () => {
		const answers: Array<AppVersionResponse | null> = [
			policy(),
			null,
			policy({ minimumVersion: null, recommendedVersion: null }),
		]
		const fetchPolicy = vi.fn(async () => answers.shift() ?? null)
		const { controller: c, clock } = controller('1.0.0', fetchPolicy)
		await c.check('start')
		expect(c.getSnapshot().state.kind).toBe('required')
		clock.now += 11 * 60_000
		await c.check('resume')
		expect(c.getSnapshot().state.kind).toBe('required') // the offline answer changed nothing
		clock.now += 1000
		await c.check('resume')
		expect(fetchPolicy).toHaveBeenCalledTimes(3) // not throttled after a failure
		expect(c.getSnapshot().state.kind).toBe('none')
	})

	it('checks at start and on resume, throttling resume', async () => {
		const fetchPolicy = vi.fn(async () => policy())
		const { controller: c, clock } = controller('2.1.0', fetchPolicy)
		await c.check('start')
		await c.check('resume')
		expect(fetchPolicy).toHaveBeenCalledTimes(1)
		clock.now += 11 * 60_000
		await c.check('resume')
		expect(fetchPolicy).toHaveBeenCalledTimes(2)
	})

	it('joins a check already in flight', async () => {
		let release: (value: AppVersionResponse) => void = () => {}
		const fetchPolicy = vi.fn(
			() => new Promise<AppVersionResponse>((resolve) => (release = resolve)),
		)
		const { controller: c } = controller('1.0.0', fetchPolicy)
		const first = c.check('start')
		const second = c.check('start')
		release(policy())
		await Promise.all([first, second])
		expect(fetchPolicy).toHaveBeenCalledTimes(1)
	})

	it('never interrupts a payment: a required update waits and shows when it ends', async () => {
		const { controller: c } = controller('1.0.0', async () => policy())
		const endPayment = c.beginPayment()
		await c.check('start')
		expect(c.getSnapshot()).toMatchObject({
			state: { kind: 'none' },
			deferred: true,
		})
		const listener = vi.fn()
		c.subscribe(listener)
		endPayment()
		expect(listener).toHaveBeenCalled()
		expect(c.getSnapshot()).toMatchObject({
			state: { kind: 'required' },
			deferred: false,
		})
		endPayment() // ending twice is harmless
		expect(c.getSnapshot().state.kind).toBe('required')
	})

	it('two payments in progress: it waits for both', async () => {
		const { controller: c } = controller('1.0.0', async () => policy())
		const a = c.beginPayment()
		const b = c.beginPayment()
		await c.check('start')
		a()
		expect(c.getSnapshot().deferred).toBe(true)
		b()
		expect(c.getSnapshot().state.kind).toBe('required')
	})

	it('falls back to the Android listing when the policy has no store link', async () => {
		const { controller: c } = controller('1.0.0', async () =>
			policy({ storeUrl: null }),
		)
		await c.check('start')
		expect(c.getSnapshot().storeUrl).toBe(
			'https://play.google.com/store/apps/details?id=com.example.mobile',
		)
	})

	it('returns the same snapshot object while nothing changed', async () => {
		const { controller: c } = controller('1.0.0', async () => policy())
		await c.check('start')
		const first = c.getSnapshot()
		c.dismiss() // required cannot be dismissed
		expect(c.getSnapshot()).toBe(first)
	})
})

describe('fetchAppVersionPolicy', () => {
	beforeEach(() => vi.useFakeTimers())
	afterEach(() => vi.useRealTimers())

	it('asks the public route with the app, platform and build slug, and reads the answer', async () => {
		const fetchImpl = vi.fn(async () => ({
			ok: true,
			json: async () => policy({ app: 'customer' }),
		}))
		const result = await fetchAppVersionPolicy({
			baseUrl: 'https://app.test/',
			app: 'customer',
			platform: 'ios',
			slug: 'brand',
			fetchImpl,
		})
		expect(result?.minimumVersion).toBe('2.0.0')
		expect(fetchImpl.mock.calls[0]![0]).toBe(
			'https://app.test/resources/app-version?app=customer&platform=ios&slug=brand',
		)
	})

	it('ignores a policy for another app or platform', async () => {
		const fetchImpl = vi.fn(async () => ({
			ok: true,
			json: async () => policy({ app: 'customer' }),
		}))
		expect(
			await fetchAppVersionPolicy({
				baseUrl: 'https://app.test',
				app: 'operator',
				platform: 'ios',
				fetchImpl,
			}),
		).toBeNull()
		const other = vi.fn(async () => ({
			ok: true,
			json: async () => policy({ platform: 'android' }),
		}))
		expect(
			await fetchAppVersionPolicy({
				baseUrl: 'https://app.test',
				app: 'operator',
				platform: 'ios',
				fetchImpl: other,
			}),
		).toBeNull()
	})

	it('is null when unreachable, not ok, malformed or too slow', async () => {
		const base = {
			baseUrl: 'https://app.test',
			app: 'operator' as const,
			platform: 'ios' as const,
		}
		expect(
			await fetchAppVersionPolicy({
				...base,
				fetchImpl: async () => {
					throw new TypeError('offline')
				},
			}),
		).toBeNull()
		expect(
			await fetchAppVersionPolicy({
				...base,
				fetchImpl: async () => ({ ok: false, json: async () => ({}) }),
			}),
		).toBeNull()
		expect(
			await fetchAppVersionPolicy({
				...base,
				fetchImpl: async () => ({ ok: true, json: async () => ({ nope: 1 }) }),
			}),
		).toBeNull()
		const slow = fetchAppVersionPolicy({
			...base,
			timeoutMs: 1000,
			fetchImpl: (_url, init) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () =>
						reject(new Error('aborted')),
					)
				}),
		})
		await vi.advanceTimersByTimeAsync(1001)
		expect(await slow).toBeNull()
	})
})

describe('fallbackStoreUrl', () => {
	it('knows the Android listing only', () => {
		expect(
			fallbackStoreUrl({
				platform: 'android',
				androidPackage: 'com.example.mobile',
			}),
		).toBe('https://play.google.com/store/apps/details?id=com.example.mobile')
		expect(
			fallbackStoreUrl({
				platform: 'ios',
				androidPackage: 'com.example.mobile',
			}),
		).toBeNull()
		expect(fallbackStoreUrl({ platform: 'android' })).toBeNull()
	})
})
