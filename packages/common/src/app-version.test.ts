import { describe, expect, it } from 'vitest'
import {
	appVersionPolicyInputSchema,
	compareVersions,
	emptyAppVersionPolicy,
	evaluateUpdate,
	isStoreUrl,
	parseVersion,
	shouldRecheckVersion,
} from './app-version.ts'

describe('versions', () => {
	it('reads 1, 1.2 and 1.2.3 and nothing else', () => {
		expect(parseVersion('1')).toEqual([1, 0, 0])
		expect(parseVersion('1.2')).toEqual([1, 2, 0])
		expect(parseVersion(' 1.2.3 ')).toEqual([1, 2, 3])
		for (const bad of [
			'',
			'v1.2',
			'1.2.3.4',
			'1.x',
			'1.2.3-beta',
			'latest',
			null,
			undefined,
		]) {
			expect(parseVersion(bad as string)).toBeNull()
		}
	})

	it('compares numbers, not strings', () => {
		expect(compareVersions('1.9.0', '1.10.0')).toBe(-1)
		expect(compareVersions('2.0', '1.99.99')).toBe(1)
		expect(compareVersions('1.2', '1.2.0')).toBe(0)
		expect(compareVersions('1.2.3', 'nope')).toBeNull()
	})
})

describe('evaluateUpdate (#299)', () => {
	const policy = {
		recommendedVersion: '2.1.0',
		minimumVersion: '2.0.0',
		message: 'Fixes order alerts.',
		storeUrl: 'https://apps.apple.com/app/id1',
	}

	it('blocks a build below the minimum, with the store link and message', () => {
		expect(evaluateUpdate({ currentVersion: '1.9.9', policy })).toMatchObject({
			kind: 'required',
			message: 'Fixes order alerts.',
			storeUrl: 'https://apps.apple.com/app/id1',
		})
	})

	it('shows a dismissable banner below the recommended version but not the minimum', () => {
		expect(evaluateUpdate({ currentVersion: '2.0.5', policy }).kind).toBe(
			'available',
		)
	})

	it('shows nothing at or above the recommended version', () => {
		expect(evaluateUpdate({ currentVersion: '2.1.0', policy }).kind).toBe(
			'none',
		)
		expect(evaluateUpdate({ currentVersion: '3.0.0', policy }).kind).toBe(
			'none',
		)
	})

	it('never blocks on data it cannot read: no policy, no version, a bad version', () => {
		expect(evaluateUpdate({ currentVersion: '1.0.0', policy: null }).kind).toBe(
			'none',
		)
		expect(evaluateUpdate({ currentVersion: undefined, policy }).kind).toBe(
			'none',
		)
		expect(evaluateUpdate({ currentVersion: 'dev', policy }).kind).toBe('none')
		expect(
			evaluateUpdate({
				currentVersion: '1.0.0',
				policy: {
					...policy,
					minimumVersion: 'garbage',
					recommendedVersion: null,
				},
			}).kind,
		).toBe('none')
	})

	it('drops a store link that is not https', () => {
		const state = evaluateUpdate({
			currentVersion: '1.0.0',
			policy: { ...policy, storeUrl: 'javascript:alert(1)' },
		})
		expect(state).toMatchObject({ kind: 'required', storeUrl: null })
	})

	it('an empty policy asks for nothing', () => {
		expect(
			evaluateUpdate({
				currentVersion: '0.0.1',
				policy: emptyAppVersionPolicy('operator', 'ios'),
			}).kind,
		).toBe('none')
	})
})

describe('appVersionPolicyInputSchema', () => {
	const base = { app: 'operator', platform: 'ios' } as const

	it('treats an empty string as no policy for that level', () => {
		const parsed = appVersionPolicyInputSchema.safeParse({
			...base,
			minimumVersion: '',
			recommendedVersion: '  ',
		})
		expect(parsed.success).toBe(true)
		if (parsed.success) {
			expect(parsed.data.minimumVersion).toBeNull()
			expect(parsed.data.recommendedVersion).toBeNull()
		}
	})

	it('accepts a policy and blank levels', () => {
		expect(
			appVersionPolicyInputSchema.safeParse({
				...base,
				recommendedVersion: '2.1.0',
				minimumVersion: '2.0.0',
				message: 'Please update',
				storeUrl: 'https://apps.apple.com/app/id1',
			}).success,
		).toBe(true)
		expect(appVersionPolicyInputSchema.safeParse({ ...base }).success).toBe(
			true,
		)
	})

	it('refuses a minimum above the recommended version, bad versions and non-https links', () => {
		expect(
			appVersionPolicyInputSchema.safeParse({
				...base,
				recommendedVersion: '1.0.0',
				minimumVersion: '2.0.0',
			}).success,
		).toBe(false)
		expect(
			appVersionPolicyInputSchema.safeParse({ ...base, minimumVersion: 'one' })
				.success,
		).toBe(false)
		expect(
			appVersionPolicyInputSchema.safeParse({
				...base,
				storeUrl: 'http://x.test',
			}).success,
		).toBe(false)
		expect(
			appVersionPolicyInputSchema.safeParse({
				...base,
				message: 'x'.repeat(301),
			}).success,
		).toBe(false)
	})
})

describe('helpers', () => {
	it('checks the store link scheme', () => {
		expect(
			isStoreUrl('https://play.google.com/store/apps/details?id=a.b'),
		).toBe(true)
		expect(isStoreUrl('market://details?id=a.b')).toBe(false)
		expect(isStoreUrl(null)).toBe(false)
	})

	it('rechecks on resume only after the throttle', () => {
		expect(shouldRecheckVersion(null, 1000)).toBe(true)
		expect(shouldRecheckVersion(1000, 1000 + 60_000)).toBe(false)
		expect(shouldRecheckVersion(1000, 1000 + 11 * 60_000)).toBe(true)
	})
})
