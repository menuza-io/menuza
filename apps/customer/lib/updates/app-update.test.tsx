import { act, renderHook, waitFor } from '@testing-library/react-native'
import { AppState, Linking } from 'react-native'
import { createAppUpdate } from './app-update'

const policy = {
	app: 'customer',
	platform: 'ios',
	recommendedVersion: '1.3.0',
	minimumVersion: '1.2.0',
	message: 'Booking fixes.',
	storeUrl: 'https://apps.apple.com/app/brand/id7',
}

function answer(body: unknown, ok = true) {
	const fetchMock = jest.fn(async () => ({ ok, json: async () => body }))
	global.fetch = fetchMock as unknown as typeof fetch
	return fetchMock
}

function make(version: string, slug: string | null = 'brand') {
	return createAppUpdate({
		version,
		platform: 'ios',
		baseUrl: 'https://app.menuza.test',
		slug,
		androidPackage: 'com.brand.app',
	})
}

describe('customer app update prompts (#299)', () => {
	beforeEach(() => {
		jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({
			remove: jest.fn(),
		})) as never)
		jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never)
	})
	afterEach(() => jest.restoreAllMocks())

	it("a build below the minimum is blocked, and Update opens that app's own store listing", async () => {
		const fetchMock = answer(policy)
		const { useAppUpdate } = make('1.1.0')
		const { result } = renderHook(() => useAppUpdate())
		await waitFor(() => expect(result.current.state.kind).toBe('required'))
		// A white-label build asks with its own slug.
		const call = fetchMock.mock.calls[0] as unknown as [string]
		expect(call[0]).toBe(
			'https://app.menuza.test/resources/app-version?app=customer&platform=ios&slug=brand',
		)
		act(() => result.current.openStore())
		expect(Linking.openURL).toHaveBeenCalledWith(
			'https://apps.apple.com/app/brand/id7',
		)
	})

	it('the un-branded app sends no slug', async () => {
		const fetchMock = answer(policy)
		const { useAppUpdate } = make('1.1.0', null)
		renderHook(() => useAppUpdate())
		await waitFor(() => expect(fetchMock).toHaveBeenCalled())
		const call = fetchMock.mock.calls[0] as unknown as [string]
		expect(call[0]).toBe(
			'https://app.menuza.test/resources/app-version?app=customer&platform=ios',
		)
	})

	it('a build below the recommended version gets a banner that can be dismissed', async () => {
		answer(policy)
		const { useAppUpdate } = make('1.2.5')
		const { result } = renderHook(() => useAppUpdate())
		await waitFor(() => expect(result.current.state.kind).toBe('available'))
		act(() => result.current.dismiss())
		expect(result.current.state.kind).toBe('none')
	})

	it('no connection means no prompt and no block', async () => {
		global.fetch = jest.fn(async () => {
			throw new TypeError('Network request failed')
		}) as unknown as typeof fetch
		const { useAppUpdate } = make('1.0.0')
		const { result } = renderHook(() => useAppUpdate())
		await act(async () => {
			await Promise.resolve()
		})
		expect(result.current.state).toEqual({ kind: 'none' })
	})

	it('a required update never interrupts a payment in progress, then shows when it ends', async () => {
		answer(policy)
		const { controller, useAppUpdate } = make('1.0.0')
		const endPayment = controller.beginPayment()
		const { result } = renderHook(() => useAppUpdate())
		await act(async () => {
			await Promise.resolve()
			await Promise.resolve()
		})
		await waitFor(() => expect(result.current.deferred).toBe(true))
		expect(result.current.state.kind).toBe('none')
		act(() => endPayment())
		expect(result.current.state.kind).toBe('required')
	})
})
