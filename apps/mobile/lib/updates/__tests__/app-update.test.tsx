import { act, renderHook, waitFor } from '@testing-library/react-native'
import { AppState, Linking } from 'react-native'
import { createAppUpdate } from '../app-update'

type Handler = (state: string) => void

const policy = {
	app: 'operator',
	platform: 'ios',
	recommendedVersion: '2.1.0',
	minimumVersion: '2.0.0',
	message: 'Fixes order alerts.',
	storeUrl: 'https://apps.apple.com/app/id1',
}

function load(version: string | undefined) {
	const { controller, useAppUpdate } = createAppUpdate({
		version,
		platform: 'ios',
		baseUrl: 'http://localhost:3001',
		androidPackage: 'com.example.operator',
	})
	return { appUpdate: controller, useAppUpdate }
}

function answer(body: unknown, ok = true) {
	const fetchMock = jest.fn(async () => ({ ok, json: async () => body }))
	global.fetch = fetchMock as unknown as typeof fetch
	return fetchMock
}

describe('operator app update prompts (#299)', () => {
	let handler: Handler | null = null
	beforeEach(() => {
		handler = null
		jest.spyOn(AppState, 'addEventListener').mockImplementation(((
			_type: string,
			next: Handler,
		) => {
			handler = next
			return { remove: jest.fn() }
		}) as never)
		jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never)
	})
	afterEach(() => {
		jest.restoreAllMocks()
	})

	it('a build below the minimum is blocked and the Update button opens the store listing', async () => {
		const fetchMock = answer(policy)
		const { useAppUpdate } = load('1.9.0')
		const { result } = renderHook(() => useAppUpdate())
		await waitFor(() => expect(result.current.state.kind).toBe('required'))
		const firstCall = fetchMock.mock.calls[0] as unknown as [string]
		expect(firstCall[0]).toBe(
			'http://localhost:3001/resources/app-version?app=operator&platform=ios',
		)
		act(() => result.current.openStore())
		expect(Linking.openURL).toHaveBeenCalledWith(
			'https://apps.apple.com/app/id1',
		)
	})

	it('a build below the recommended version gets a banner that can be dismissed', async () => {
		answer(policy)
		const { useAppUpdate } = load('2.0.5')
		const { result } = renderHook(() => useAppUpdate())
		await waitFor(() => expect(result.current.state.kind).toBe('available'))
		act(() => result.current.dismiss())
		expect(result.current.state.kind).toBe('none')
	})

	it('no connection means no prompt and no block', async () => {
		global.fetch = jest.fn(async () => {
			throw new TypeError('Network request failed')
		}) as unknown as typeof fetch
		const { useAppUpdate } = load('1.0.0')
		const { result } = renderHook(() => useAppUpdate())
		await act(async () => {
			await Promise.resolve()
		})
		expect(result.current.state).toEqual({ kind: 'none' })
	})

	it('an up-to-date build sees nothing, and a bad answer changes nothing', async () => {
		answer(policy)
		const upToDate = load('2.1.0')
		const first = renderHook(() => upToDate.useAppUpdate())
		await act(async () => {
			await Promise.resolve()
		})
		expect(first.result.current.state.kind).toBe('none')

		answer({ unexpected: true })
		const old = load('1.0.0')
		const second = renderHook(() => old.useAppUpdate())
		await act(async () => {
			await Promise.resolve()
		})
		expect(second.result.current.state.kind).toBe('none')
	})

	it('asks again when the app comes back to the foreground', async () => {
		const fetchMock = answer({
			...policy,
			minimumVersion: null,
			recommendedVersion: null,
		})
		const { useAppUpdate, appUpdate } = load('1.0.0')
		renderHook(() => useAppUpdate())
		await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
		// Resume inside the throttle window is skipped; after it, it asks again.
		act(() => handler?.('active'))
		expect(fetchMock).toHaveBeenCalledTimes(1)
		const realNow = Date.now
		Date.now = () => realNow() + 11 * 60_000
		try {
			answer(policy)
			await act(async () => {
				handler?.('active')
				await Promise.resolve()
			})
			await waitFor(() =>
				expect(appUpdate.getSnapshot().state.kind).toBe('required'),
			)
		} finally {
			Date.now = realNow
		}
	})
})
