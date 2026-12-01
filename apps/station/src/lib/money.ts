import { formatMinor } from '@repo/common/money-format'
import { i18n } from '@lingui/core'

export const toCents = (amount: number): number => Math.round(amount * 100)

/**
 * Accepts 10.5, 10,5, Arabic-Indic digits and the Arabic decimal separator
 * (U+066B, `٫`; its thousands separator U+066C is ignored). Null when it is not
 * a number.
 */
export function parseDecimal(raw: string): number | null {
	const normalized = raw
		.trim()
		.replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
		.replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
		.replace(/\u066C/g, '')
		.replace(/[\u066B,]/, '.')
	if (!/^\d+(\.\d+)?$/.test(normalized)) return null
	const value = Number(normalized)
	return Number.isFinite(value) ? value : null
}

const isRtl = (locale: string) => /^(ar|fa|he|ur)\b/i.test(locale)

export type MoneyFormatter = (cents: number) => string

/**
 * The till's amounts: the shared money package (`@repo/common/money-format`,
 * #197) bound to a currency and to the language the till is in when it is
 * called, so a language switch needs no new formatter. In a right-to-left
 * interface the amount is isolated (as `<bdi>` would), so its sign, digits and
 * currency keep their order inside a sentence.
 */
export const moneyFormatter =
	(currency: string, locale?: string): MoneyFormatter =>
	(cents) => {
		const language = locale ?? (i18n.locale || 'en')
		return formatMinor(cents, currency, language, { isolate: isRtl(language) })
	}
