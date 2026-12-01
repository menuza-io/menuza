import { describe, expect, it, vi } from 'vitest'
import { MONEY_PARITY_CASES, normalizeMoneyText } from './money-format-cases.ts'
import {
	createMajorMoneyFormatter,
	createMoneyFormatter,
	formatCompact,
	formatDifference,
	formatMajor,
	formatMinor,
	formatMinorOrFree,
	moneyLocale,
} from './money-format.ts'

// Intl marks Arabic output with invisible direction characters; the table
// compares the visible text.
const visible = (text: string) =>
	text.replace(/[‎‏؜⁦-⁩]/g, '').replace(/ /g, ' ')

describe('formatMinor, one table for every surface (#197)', () => {
	// currency, minor units, locale, expected visible text
	const table: Array<[string, number, string, string]> = [
		['USD', 1250, 'en', '$12.50'],
		['USD', -1250, 'en', '-$12.50'],
		['USD', 0, 'en', '$0.00'],
		['USD', 123456789, 'en', '$1,234,567.89'],
		['USD', 1250, 'ar', '$12.50'],
		['USD', 1250, 'fr', '$12.50'],
		['USD', 123456789, 'de', '$1,234,567.89'],
		['CAD', 123456, 'ar', '$1,234.56'],
		['CAD', 1250, 'en', '$12.50'],
		['SAR', 1250, 'en', 'SAR 12.50'],
		['SAR', 1250, 'ar', '12.50 ر.س.'],
		['SAR', -1250, 'ar', '-12.50 ر.س.'],
		['SAR', 1250, 'ar-SA', '12.50 ر.س.'],
		['JPY', 1500, 'en', '¥1,500'],
		['JPY', 1500, 'ar', '1,500 JP¥'],
		['KWD', 1550, 'en', 'KWD 1.550'],
		['KWD', 1550, 'ar', '1.550 د.ك.'],
		['EUR', 1250, 'en', '€12.50'],
		['EUR', 1250, 'fr', '12,50 €'],
	]
	it.each(table)('%s %i in %s is %s', (currency, minor, locale, expected) => {
		expect(visible(formatMinor(minor, currency, locale))).toBe(expected)
	})

	it('writes Western digits in every language, whatever the platform defaults to', () => {
		for (const locale of ['ar', 'ar-SA', 'ar-EG', 'ar-AE', 'en', 'fr']) {
			expect(formatMinor(123456, 'SAR', locale)).toMatch(/1[,.\s  ]?234[.,]56/)
			expect(formatMinor(123456, 'SAR', locale)).not.toMatch(/[٠-٩۰-۹]/)
		}
		expect(moneyLocale('ar')).toBe('ar-u-nu-latn')
		expect(moneyLocale('ar-SA')).toBe('ar-SA-u-nu-latn')
		expect(moneyLocale('ar-u-nu-arab')).toBe('ar-u-nu-arab')
		expect(moneyLocale('en-u-ca-gregory')).toBe('en-u-ca-gregory-nu-latn')
		expect(moneyLocale('')).toBe('en-u-nu-latn')
		expect(moneyLocale(undefined)).toBe('en-u-nu-latn')
	})

	it('writes dollars the same way in every language, never US$ or CA$', () => {
		for (const locale of ['en', 'en-AU', 'en-CA', 'ar', 'fr', 'de', 'zh']) {
			expect(formatMinor(1250, 'USD', locale)).toBe('$12.50')
			expect(formatMinor(1250, 'CAD', locale)).toBe('$12.50')
			expect(formatMinor(-1250, 'USD', locale)).toBe('-$12.50')
		}
	})

	it('takes the decimals from the currency, not from a hard-coded 100', () => {
		expect(formatMajor(1500, 'JPY', 'en')).toBe('¥1,500')
		expect(formatMinor(1500, 'JPY', 'en')).toBe('¥1,500')
		expect(visible(formatMinor(1550, 'KWD', 'en'))).toBe('KWD 1.550')
		expect(visible(formatMinor(5, 'BHD', 'en'))).toBe('BHD 0.005')
	})

	it('formats major units the same way', () => {
		expect(formatMajor(12.5, 'USD', 'en')).toBe('$12.50')
		expect(visible(formatMajor(12.5, 'sar', 'en'))).toBe('SAR 12.50')
	})

	it('never throws: an unknown or malformed currency, a bad locale, a bad number', () => {
		expect(visible(formatMinor(1250, 'XYZ', 'en'))).toBe('XYZ 12.50')
		expect(formatMinor(1250, 'dollars', 'en')).toBe('12.50 DOLLARS')
		expect(formatMinor(1250, '$', 'en')).toBe('12.50 $')
		expect(formatMinor(1250, '', 'en')).toBe('12.50')
		expect(formatMinor(1250, null, 'en')).toBe('12.50')
		expect(formatMinor(1250, undefined, undefined)).toBe('12.50')
		expect(formatMinor(1250, 'USD', 'not a locale!!')).toBe('$12.50')
		expect(formatMinor(Number.NaN, 'USD', 'en')).toBe('$0.00')
		expect(formatMinor(Number.POSITIVE_INFINITY, 'USD', 'en')).toBe('$0.00')
	})

	it('builds one formatter per language and currency', () => {
		const Real = Intl.NumberFormat
		let built = 0
		const Counting = function (
			locale?: string | string[],
			options?: Intl.NumberFormatOptions,
		) {
			built += 1
			return new Real(locale, options)
		} as unknown as typeof Intl.NumberFormat
		Intl.NumberFormat = Counting
		try {
			formatMinor(100, 'GBP', 'en-GB')
			const first = built
			expect(first).toBeGreaterThan(0)
			formatMinor(200, 'GBP', 'en-GB')
			formatMinor(300, 'GBP', 'en-GB')
			expect(built).toBe(first)
		} finally {
			Intl.NumberFormat = Real
		}
	})

	it('isolates an amount for a right-to-left sentence only when asked', () => {
		expect(formatMinor(1250, 'SAR', 'ar')).not.toMatch(/[⁨⁩]/)
		const isolated = formatMinor(1250, 'SAR', 'ar', { isolate: true })
		expect(isolated.startsWith('⁨')).toBe(true)
		expect(isolated.endsWith('⁩')).toBe(true)
		expect(visible(isolated)).toBe('12.50 ر.س.')
	})
})

describe('formatCompact', () => {
	it.each([
		[123400, 'USD', 'en', '$1.2K'],
		[123400000, 'USD', 'en', '$1.2M'],
		[5000, 'USD', 'en', '$50'],
		[123400, 'JPY', 'en', '¥123.4K'],
	])('%i %s in %s is %s', (minor, currency, locale, expected) => {
		expect(formatCompact(minor, currency, locale)).toBe(expected)
	})

	it('keeps Western digits in Arabic', () => {
		expect(formatCompact(123400, 'SAR', 'ar')).not.toMatch(/[٠-٩]/)
		expect(formatCompact(123400, 'SAR', 'ar')).toMatch(/1\.2/)
	})

	it('falls back to a K, M, B shape where compact notation is missing', () => {
		const real = Intl.NumberFormat
		const noCompact = function (
			locale?: string,
			options?: Intl.NumberFormatOptions,
		) {
			const { notation: _notation, ...rest } = options ?? {}
			return new real(locale, rest)
		} as unknown as typeof Intl.NumberFormat
		Object.assign(noCompact, real)
		vi.stubGlobal('Intl', { ...Intl, NumberFormat: noCompact })
		try {
			// A new currency so no cached formatter hides the stub.
			expect(visible(formatCompact(123400, 'CHF', 'en'))).toBe('CHF 1.2K')
		} finally {
			vi.unstubAllGlobals()
		}
	})
})

describe('formatDifference', () => {
	it('writes the sign: +2.00 / -2.00 / no sign at zero', () => {
		expect(formatDifference(200, 'USD', 'en')).toBe('+$2.00')
		expect(formatDifference(-200, 'USD', 'en')).toBe('-$2.00')
		expect(formatDifference(0, 'USD', 'en')).toBe('$0.00')
		expect(visible(formatDifference(250, 'SAR', 'ar'))).toBe('+2.50 ر.س.')
		expect(visible(formatDifference(-250, 'SAR', 'ar'))).toBe('-2.50 ر.س.')
	})
})

describe('free and formatters', () => {
	it('says the translated word for zero and the amount otherwise', () => {
		expect(formatMinorOrFree(0, 'USD', 'en', 'Free')).toBe('Free')
		expect(formatMinorOrFree(0, 'SAR', 'ar', 'مجاني')).toBe('مجاني')
		expect(formatMinorOrFree(150, 'USD', 'en', 'Free')).toBe('$1.50')
	})

	it('makes a formatter over minor or major units', () => {
		expect(createMoneyFormatter('USD', 'en')(1250)).toBe('$12.50')
		expect(createMajorMoneyFormatter('USD', 'en')(12.5)).toBe('$12.50')
	})
})

describe('the same amount reads the same everywhere', () => {
	it('is one function: a given amount, currency and language has one text', () => {
		const a = formatMinor(98765, 'SAR', 'ar')
		const b = createMoneyFormatter('SAR', 'ar')(98765)
		const c = formatMajor(987.65, 'SAR', 'ar')
		expect(b).toBe(a)
		expect(c).toBe(a)
	})
})

describe('more decimals for a small unit cost', () => {
	it('uses the requested decimals', () => {
		expect(
			formatMajor(0.0123, 'SAR', 'en', {
				fractionDigits: { min: 2, max: 4 },
			}).replace(/ /g, ' '),
		).toBe('SAR 0.0123')
		expect(
			formatMajor(1.5, 'SAR', 'en', {
				fractionDigits: { min: 2, max: 4 },
			}).replace(/ /g, ' '),
		).toBe('SAR 1.50')
	})
})

describe('trimWholeAmounts', () => {
	it('drops the decimals of a whole amount only', () => {
		expect(formatMinor(500, 'USD', 'en', { trimWholeAmounts: true })).toBe('$5')
		expect(formatMinor(550, 'USD', 'en', { trimWholeAmounts: true })).toBe(
			'$5.50',
		)
		expect(formatMinor(1500, 'JPY', 'en', { trimWholeAmounts: true })).toBe(
			'¥1,500',
		)
		expect(
			formatMinor(1000, 'KWD', 'en', { trimWholeAmounts: true }).replace(
				/\u00A0/g,
				' ',
			),
		).toBe('KWD 1')
	})
})

describe('the parity cases every surface is tested against', () => {
	it.each(MONEY_PARITY_CASES)('$minor $currency in $locale is $text', (c) => {
		expect(normalizeMoneyText(formatMinor(c.minor, c.currency, c.locale))).toBe(
			c.text,
		)
	})
})
