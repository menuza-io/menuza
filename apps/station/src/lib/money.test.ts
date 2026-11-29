import { i18n } from '@lingui/core'
import { describe, expect, it } from 'vitest'
import { moneyFormatter, parseDecimal, toCents } from './money.ts'

describe('moneyFormatter', () => {
	it('is the shared money package bound to a currency and a language', () => {
		expect(moneyFormatter('USD', 'en')(1250)).toBe('$12.50')
		expect(moneyFormatter('USD', 'en')(-1250)).toBe('-$12.50')
	})

	it('isolates an amount in a right-to-left language, as <bdi> would, with Western digits', () => {
		const text = moneyFormatter('SAR', 'ar')(1250)
		expect(text.startsWith('\u2068')).toBe(true)
		expect(text.endsWith('\u2069')).toBe(true)
		expect(text).toMatch(/12\.50/)
		expect(text).not.toMatch(/[\u0660-\u0669]/)
	})

	it('uses the language active when it is called', () => {
		// The test setup activates English.
		expect(i18n.locale).toBeTruthy()
		expect(moneyFormatter('USD')(500)).toBe('$5.00')
	})
})

describe('typed amounts', () => {
	it('reads Arabic digits and the Arabic decimal mark', () => {
		expect(parseDecimal('١٢٫٥')).toBe(12.5)
		expect(parseDecimal('10,5')).toBe(10.5)
		expect(parseDecimal('abc')).toBeNull()
	})

	it('turns an amount into cents', () => {
		expect(toCents(10.5)).toBe(1050)
	})
})
