import { currencyExponent } from './money.ts'

/**
 * The one way every surface writes money (#197): the App, Admin, Sites,
 * Station, the customer app, the regional API's emails and the reports. A
 * caller passes the amount, the currency and the locale; this module decides
 * decimals, the symbol and its position, and the digits. Display only: receipts
 * and ZATCA documents keep their own fixed formats and never come through here.
 * Currency conversion is not done here either: an order is always written in
 * the currency stored on the order, which the caller passes.
 *
 * The rules, the same everywhere:
 *  - Decimals are the currency's own (USD, SAR 2; JPY 0; KWD 3).
 *  - Digits are always Western (0-9), in every language, so one amount reads
 *    the same on a phone, a till and an email. Arabic keeps the Arabic
 *    currency sign and separators of its locale ("12.50 ر.س."), only the digits
 *    are Western. (Platforms differ on Arabic-Indic digits by default; this
 *    removes the difference.)
 *  - USD and CAD always read `$12.00` (the English pattern, a plain `$`, never
 *    `US$` / `CA$`) in every language, so a dollar price is the same text on
 *    every page and in every email. Other currencies follow their language's
 *    own pattern (SAR in Arabic is "12.50 ر.س.").
 *  - A currency code Intl cannot format (malformed) is shown as the plain
 *    number and the code ("12.50 DOLLARS"), and this module never throws.
 *  - A formatter is built once per language and currency and cached; it uses
 *    only `Intl.NumberFormat`, which Workers, Node, browsers and Hermes all have.
 */

export type MoneyFormatOptions = {
	/**
	 * More (or fewer) decimals than the currency's own, for an amount that needs
	 * them: the cost of one gram, a price per unit. Default: the currency's own.
	 */
	fractionDigits?: { min?: number; max?: number }
	/**
	 * Drop the decimals of a whole amount ("$5", "SAR 20") and keep them
	 * otherwise ("$5.50"): for short offers such as "$5 off". Only `formatMinor`
	 * knows whether an amount is whole; it does nothing in `formatMajor`.
	 */
	trimWholeAmounts?: boolean
	/**
	 * Wrap the result in Unicode bidi isolates (the text equivalent of
	 * `<bdi>`), for an amount embedded in a sentence in a right-to-left
	 * interface such as the till. Not a formatting change: it adds no visible
	 * characters.
	 */
	isolate?: boolean
}

const DOLLAR_SIGN_CURRENCIES = new Set(['USD', 'CAD'])
const FSI = '⁨'
const PDI = '⁩'
const FALLBACK_LOCALE = 'en'

/** `ar-SA` -> `ar-SA-u-nu-latn`: Western digits whatever the platform defaults to. */
export function moneyLocale(locale?: string | null): string {
	const base = (locale ?? '').trim().replace(/_/g, '-') || FALLBACK_LOCALE
	if (/-u-/i.test(base)) {
		return /-nu-/i.test(base) ? base : `${base}-nu-latn`
	}
	return `${base}-u-nu-latn`
}

type Variant = 'currency' | 'compact' | 'short'

const formatters = new Map<string, Intl.NumberFormat | null>()

function numberFormat(
	locale: string | null | undefined,
	currency: string,
	variant: Variant,
	digits?: MoneyFormatOptions['fractionDigits'],
): Intl.NumberFormat | null {
	// Dollar prices keep one shape in every language (see the rules above).
	const tag = DOLLAR_SIGN_CURRENCIES.has(currency)
		? `en-US-u-nu-latn`
		: moneyLocale(locale)
	const key = `${tag}|${currency}|${variant}|${digits?.min ?? ''}-${digits?.max ?? ''}`
	const cached = formatters.get(key)
	if (cached !== undefined) return cached
	let formatter: Intl.NumberFormat | null = null
	const options: Intl.NumberFormatOptions = {
		style: 'currency',
		currency,
		...(DOLLAR_SIGN_CURRENCIES.has(currency)
			? { currencyDisplay: 'narrowSymbol' }
			: {}),
		...(variant === 'compact'
			? {
					notation: 'compact',
					minimumFractionDigits: 0,
					maximumFractionDigits: 1,
				}
			: {}),
		// One decimal at most, for the manual K, M, B shape.
		...(variant === 'short'
			? { minimumFractionDigits: 0, maximumFractionDigits: 1 }
			: {}),
		...(variant === 'currency' && digits
			? (() => {
					const base = currencyExponent(currency)
					const min =
						digits.min !== undefined
							? digits.min
							: digits.max !== undefined
								? Math.min(base, digits.max)
								: undefined
					const max =
						digits.max !== undefined
							? digits.max
							: digits.min !== undefined
								? Math.max(base, digits.min)
								: undefined
					return {
						...(min !== undefined ? { minimumFractionDigits: min } : {}),
						...(max !== undefined ? { maximumFractionDigits: max } : {}),
					}
				})()
			: {}),
	}
	for (const candidate of [tag, `${FALLBACK_LOCALE}-u-nu-latn`]) {
		try {
			formatter = new Intl.NumberFormat(candidate, options)
			break
		} catch {
			formatter = null
		}
	}
	formatters.set(key, formatter)
	return formatter
}

function cleanCode(currency: string | null | undefined): string {
	return (currency ?? '').trim().toUpperCase()
}

function finite(value: number): number {
	return Number.isFinite(value) ? value : 0
}

/** The plain number and the raw code, for a currency Intl cannot format. */
function numberWithCode(
	value: number,
	code: string,
	locale: string | null | undefined,
	fractionDigits: number,
): string {
	let text: string
	try {
		text = new Intl.NumberFormat(moneyLocale(locale), {
			minimumFractionDigits: fractionDigits,
			maximumFractionDigits: fractionDigits,
		}).format(value)
	} catch {
		text = value.toFixed(fractionDigits)
	}
	return code ? `${text} ${code}` : text
}

function isolate(
	text: string,
	options: MoneyFormatOptions | undefined,
): string {
	return options?.isolate ? `${FSI}${text}${PDI}` : text
}

/** An amount in major units (12.5) written in `currency`. */
export function formatMajor(
	major: number,
	currency: string | null | undefined,
	locale?: string | null,
	options?: MoneyFormatOptions,
): string {
	const value = finite(major)
	const code = cleanCode(currency)
	const formatter = code
		? numberFormat(locale, code, 'currency', options?.fractionDigits)
		: null
	if (!formatter) {
		return isolate(
			numberWithCode(value, code, locale, currencyExponent(code || null)),
			options,
		)
	}
	return isolate(formatter.format(value), options)
}

/** An amount in minor units (1250 cents) written in `currency`. */
export function formatMinor(
	minor: number,
	currency: string | null | undefined,
	locale?: string | null,
	options?: MoneyFormatOptions,
): string {
	const exponent = currencyExponent(cleanCode(currency) || null)
	const whole =
		options?.trimWholeAmounts && finite(minor) % 10 ** exponent === 0
	return formatMajor(
		finite(minor) / 10 ** exponent,
		currency,
		locale,
		whole ? { ...options, fractionDigits: { min: 0, max: 0 } } : options,
	)
}

const COMPACT_SUFFIXES: Array<[number, string]> = [
	[1e12, 'T'],
	[1e9, 'B'],
	[1e6, 'M'],
	[1e3, 'K'],
]

/**
 * A short axis-style amount in major units ("$1.2K"). Uses Intl's compact
 * notation, and where a platform lacks it, the same K, M, B shape in English.
 */
export function formatCompactMajor(
	major: number,
	currency: string | null | undefined,
	locale?: string | null,
	options?: MoneyFormatOptions,
): string {
	const value = finite(major)
	const code = cleanCode(currency)
	const formatter = code ? numberFormat(locale, code, 'compact') : null
	if (formatter) {
		try {
			// A platform without compact notation reports the full number: detect it.
			if (formatter.resolvedOptions().notation === 'compact') {
				return isolate(formatter.format(value), options)
			}
		} catch {
			// Fall through to the manual shape.
		}
	}
	const abs = Math.abs(value)
	let stepIndex = COMPACT_SUFFIXES.findIndex(([size]) => abs >= size)
	let step = stepIndex >= 0 ? COMPACT_SUFFIXES[stepIndex] : undefined
	let scaled = step ? value / step[0] : value
	let rounded = Math.round(scaled * 10) / 10
	if (step && Math.abs(rounded) >= 1000 && stepIndex > 0) {
		stepIndex -= 1
		step = COMPACT_SUFFIXES[stepIndex]!
		scaled = value / step[0]
		rounded = Math.round(scaled * 10) / 10
	}
	const shortFormatter = code ? numberFormat(locale, code, 'short') : null
	const plain = shortFormatter
		? shortFormatter.format(rounded)
		: formatMajor(rounded, currency, locale)
	// Insert the suffix after the digits of the formatted number.
	const text = step ? plain.replace(/(\d)(?!.*\d)/u, `$1${step[1]}`) : plain
	return isolate(text, options)
}

/** A short axis-style amount in minor units ("$1.2K"). */
export function formatCompact(
	minor: number,
	currency: string | null | undefined,
	locale?: string | null,
	options?: MoneyFormatOptions,
): string {
	const exponent = currencyExponent(cleanCode(currency) || null)
	return formatCompactMajor(
		finite(minor) / 10 ** exponent,
		currency,
		locale,
		options,
	)
}

/** A price change in minor units with its sign: "+$2.00", "-$2.00", "$0.00". */
export function formatDifference(
	minor: number,
	currency: string | null | undefined,
	locale?: string | null,
	options?: MoneyFormatOptions,
): string {
	const value = finite(minor)
	const body = formatMinor(
		Math.abs(value),
		currency,
		locale,
		options ? { ...options, isolate: false } : undefined,
	)
	const rtl = /^(ar|fa|he|ur)\b/i.test((locale ?? '').trim())
	const mark = rtl ? '‎' : ''
	const text =
		value > 0 ? `${mark}+${body}` : value < 0 ? `${mark}-${body}` : body
	return isolate(text, options)
}

/** The amount, or the (translated) word for no charge when it is zero. */
export function formatMinorOrFree(
	minor: number,
	currency: string | null | undefined,
	locale: string | null | undefined,
	freeLabel: string,
	options?: MoneyFormatOptions,
): string {
	return finite(minor) === 0
		? freeLabel
		: formatMinor(minor, currency, locale, options)
}

/** A formatter for one currency and language, over minor units. */
export function createMoneyFormatter(
	currency: string | null | undefined,
	locale?: string | null,
	options?: MoneyFormatOptions,
): (minor: number) => string {
	return (minor) => formatMinor(minor, currency, locale, options)
}

/** The same, over major units (a price already in dollars). */
export function createMajorMoneyFormatter(
	currency: string | null | undefined,
	locale?: string | null,
	options?: MoneyFormatOptions,
): (major: number) => string {
	return (major) => formatMajor(major, currency, locale, options)
}
