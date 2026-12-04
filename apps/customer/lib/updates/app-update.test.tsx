import { AppState, Linking } from 'react-native'
import { act } from 'react-test-renderer'
import { render as mountElement } from '../../test/render'
import { createAppUpdate } from './app-update'

const policy = {
	app: 'customer',
	platform: 'ios',
	recommendedVersion: '1.3.0',
	minimumVersion: '1.2.0',
	message: 'Bug fixes.',
	storeUrl: 'https://apps.apple.com/app/acme/id7',
}

function answer(body: unknown, ok = true) {
	const fetchMock = jest.fn(async () => ({ ok, json: async () => body }))
	global.fetch = fetchMock as unknown as typeof fetch
	return fetchMock
}

function make(version: string, slug: string | null = 'acme') {
	return createAppUpdate({
		version,
		platform: 'ios',
		baseUrl: 'https://app.example.test',
		slug,
		androidPackage: 'com.acme.app',
	})
}

/** Mounts the hook and lets the start check settle. */
async function mount(version: string, slug?: string | null) {
	const app = make(version, slug)
	const current: { value: ReturnType<typeof app.useAppUpdate> | null } = {
		value: null,
	}
	function Probe() {
		current.value = app.useAppUpdate()
		return null
	}
	mountElement(<Probe />)
	// eslint-disable-next-line testing-library/no-unnecessary-act -- flushes the policy fetch, not a Testing Library call
	await act(async () => {
		for (let i = 0; i < 5; i += 1) await Promise.resolve()
	})
	return current as { value: ReturnType<typeof app.useAppUpdate> }
}

describe('customer app update prompts', () => {
	beforeEach(() => {
		jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({
			remove: jest.fn(),
		})) as never)
		jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never)
	})
	afterEach(() => jest.restoreAllMocks())

	it('blocks a build below the minimum and Update opens the store link', async () => {
		const fetchMock = answer(policy)
		const hook = await mount('1.1.0')
		expect(hook.value.state.kind).toBe('required')
		const call = fetchMock.mock.calls[0] as unknown as [string]
		expect(call[0]).toBe(
			'https://app.example.test/resources/app-version?app=customer&platform=ios&slug=acme',
		)
		act(() => hook.value.openStore())
		expect(Linking.openURL).toHaveBeenCalledWith(
			'https://apps.apple.com/app/acme/id7',
		)
	})

	it('the un-branded app sends no slug', async () => {
		const fetchMock = answer(policy)
		await mount('1.1.0', null)
		const call = fetchMock.mock.calls[0] as unknown as [string]
		expect(call[0]).toBe(
			'https://app.example.test/resources/app-version?app=customer&platform=ios',
		)
	})

	it('shows a dismissable banner below the recommended version', async () => {
		answer(policy)
		const hook = await mount('1.2.5')
		expect(hook.value.state.kind).toBe('available')
		act(() => hook.value.dismiss())
		expect(hook.value.state.kind).toBe('none')
	})

	it('a failed fetch never prompts or blocks', async () => {
		global.fetch = jest.fn(async () => {
			throw new TypeError('Network request failed')
		}) as unknown as typeof fetch
		const hook = await mount('1.0.0')
		expect(hook.value.state).toEqual({ kind: 'none' })
	})

	it('a build at the recommended version sees nothing', async () => {
		answer(policy)
		const hook = await mount('1.3.0')
		expect(hook.value.state.kind).toBe('none')
	})
})
