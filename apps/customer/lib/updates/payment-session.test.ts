import { createAppUpdate } from './app-update'
import { trackPaymentSession } from './payment-session'

const policy = {
	app: 'customer',
	platform: 'ios',
	recommendedVersion: null,
	minimumVersion: '9.0.0',
	message: null,
	storeUrl: 'https://apps.apple.com/app/brand/id7',
}

const mockHolder: { current: ReturnType<typeof createAppUpdate> | null } = {
	current: null,
}
jest.mock('./app-update', () => ({
	...jest.requireActual('./app-update'),
	appUpdateInstance: () => mockHolder.current,
}))

describe('trackPaymentSession (#299)', () => {
	it('holds a required update while the in-app browser is open and releases it when it closes', async () => {
		global.fetch = jest.fn(async () => ({
			ok: true,
			json: async () => policy,
		})) as unknown as typeof fetch
		const update = createAppUpdate({
			version: '1.0.0',
			platform: 'ios',
			baseUrl: 'https://app.menuza.test',
		})
		mockHolder.current = update

		let closeBrowser: (value: { type: string }) => void = () => {}
		const browser = new Promise<{ type: string }>((resolve) => {
			closeBrowser = resolve
		})
		const tracked = trackPaymentSession(browser)
		await update.controller.check('start')
		expect(update.controller.getSnapshot()).toMatchObject({
			state: { kind: 'none' },
			deferred: true,
		})

		closeBrowser({ type: 'dismiss' })
		await expect(tracked).resolves.toEqual({ type: 'dismiss' })
		await Promise.resolve()
		expect(update.controller.getSnapshot().state.kind).toBe('required')
	})

	it('releases the hold when the browser fails, and never changes what it returns', async () => {
		const update = createAppUpdate({
			version: '1.0.0',
			platform: 'ios',
			baseUrl: 'https://app.menuza.test',
		})
		mockHolder.current = update
		const failing = Promise.reject(new Error('browser failed'))
		const tracked = trackPaymentSession(failing)
		await expect(tracked).rejects.toThrow('browser failed')
		await Promise.resolve()
		expect(update.controller.getSnapshot().deferred).toBe(false)
	})

	it('does nothing when there is no update machinery', async () => {
		mockHolder.current = null
		const tracked = trackPaymentSession(Promise.resolve('ok'))
		await expect(tracked).resolves.toBe('ok')
	})
})
