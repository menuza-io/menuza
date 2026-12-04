import { destinationForPush, siteBaseUrl } from './tap'

const site = { origin: 'https://acme.epic-startup.com', host: null }

describe('destinationForPush', () => {
	it('opens the profile screen for a profile path', () => {
		expect(destinationForPush({ url: '/profile' }, site)).toEqual({
			kind: 'screen',
			pathname: '/profile',
		})
		expect(destinationForPush({ url: '/profile/rewards?x=1' }, site)).toEqual({
			kind: 'screen',
			pathname: '/profile',
		})
	})

	it('does not treat a longer name as the profile screen', () => {
		expect(destinationForPush({ url: '/profiles' }, site)).toEqual({
			kind: 'web',
			url: 'https://acme.epic-startup.com/profiles',
		})
	})

	it('opens any other path on the bound site, never another host', () => {
		expect(destinationForPush({ url: '/shop?item=1' }, site)).toEqual({
			kind: 'web',
			url: 'https://acme.epic-startup.com/shop?item=1',
		})
	})

	it('ignores absolute, protocol-relative and malformed addresses', () => {
		for (const url of [
			'https://evil.test/x',
			'//evil.test/x',
			'javascript:alert(1)',
			'/has space',
			'/back\\slash',
			`/${'a'.repeat(300)}`,
		]) {
			expect(destinationForPush({ url }, site)).toEqual({ kind: 'none' })
		}
	})

	it('opens the app where it is when there is no path or no site origin', () => {
		expect(destinationForPush({}, site)).toEqual({ kind: 'none' })
		expect(destinationForPush({ url: null }, site)).toEqual({ kind: 'none' })
		expect(
			destinationForPush({ url: '/shop' }, { origin: null, host: 'acme.test' }),
		).toEqual({ kind: 'none' })
	})

	it('trims a trailing slash from the site origin', () => {
		expect(siteBaseUrl({ origin: 'https://a.test/', host: null })).toBe(
			'https://a.test',
		)
	})
})
