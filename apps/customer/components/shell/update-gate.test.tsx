import { setupI18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { Text } from 'react-native'
import { findPressables, press, render } from '../../test/render'
import { UpdateGate } from './update-gate'

const mockUpdate = {
	state: { kind: 'none' } as
		| { kind: 'none' }
		| { kind: 'available' | 'required'; message: string | null },
	storeUrl: 'https://apps.apple.com/app/acme/id7' as string | null,
	deferred: false,
	dismiss: jest.fn(),
	openStore: jest.fn(),
}

jest.mock('../../lib/updates/app-update', () => ({
	useAppUpdate: () => mockUpdate,
}))

function renderGate() {
	const i18n = setupI18n({ locale: 'en', messages: { en: {} } })
	return render(
		<I18nProvider i18n={i18n}>
			<UpdateGate>
				<Text>the app</Text>
			</UpdateGate>
		</I18nProvider>,
	)
}

function texts(renderer: ReturnType<typeof renderGate>) {
	return JSON.stringify(renderer.toJSON())
}

beforeEach(() => {
	jest.clearAllMocks()
	mockUpdate.state = { kind: 'none' }
	mockUpdate.storeUrl = 'https://apps.apple.com/app/acme/id7'
})

describe('UpdateGate', () => {
	it('shows only the app when no update is asked for', () => {
		const renderer = renderGate()
		expect(texts(renderer)).toContain('the app')
		expect(findPressables(renderer.root)).toHaveLength(0)
	})

	it('shows a dismissable banner with an Update button', () => {
		mockUpdate.state = { kind: 'available', message: 'Bug fixes.' }
		const renderer = renderGate()
		expect(texts(renderer)).toContain('Bug fixes.')
		const [update, dismiss] = findPressables(renderer.root)
		press(update!)
		expect(mockUpdate.openStore).toHaveBeenCalledTimes(1)
		press(dismiss!)
		expect(mockUpdate.dismiss).toHaveBeenCalledTimes(1)
	})

	it('blocks use below the minimum with a working Update button', () => {
		mockUpdate.state = { kind: 'required', message: null }
		const renderer = renderGate()
		expect(texts(renderer)).toContain('Please update the app')
		press(findPressables(renderer.root)[0]!)
		expect(mockUpdate.openStore).toHaveBeenCalledTimes(1)
	})

	it('without a store link it says where to update, with no dead button', () => {
		mockUpdate.state = { kind: 'required', message: null }
		mockUpdate.storeUrl = null
		const renderer = renderGate()
		expect(findPressables(renderer.root)).toHaveLength(0)
		expect(texts(renderer)).toContain('Open the App Store')
	})
})
