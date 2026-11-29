/**
 * The amounts every surface must write the same way (#197): shared by the
 * package's own table test and by one render test per surface (App, Sites,
 * Station, the customer app, the regional API's emails), so "the same amount,
 * currency and locale reads identically everywhere" is checked where each
 * surface really formats, not only in the package.
 */
export const MONEY_PARITY_CASES: ReadonlyArray<{
	minor: number
	currency: string
	locale: string
	/** The text with invisible direction marks and no-break spaces normalised. */
	text: string
}> = [
	{ minor: 1250, currency: 'USD', locale: 'en', text: '$12.50' },
	{ minor: 1250, currency: 'USD', locale: 'ar', text: '$12.50' },
	{ minor: 1250, currency: 'SAR', locale: 'en', text: 'SAR 12.50' },
	{ minor: 1250, currency: 'SAR', locale: 'ar', text: '12.50 ر.س.' },
	{ minor: 1500, currency: 'JPY', locale: 'en', text: '¥1,500' },
	{ minor: 1550, currency: 'KWD', locale: 'en', text: 'KWD 1.550' },
	{ minor: 98765, currency: 'SAR', locale: 'ar', text: '987.65 ر.س.' },
]

/** Normalises what Intl adds for direction and spacing, so a case compares as text. */
export function normalizeMoneyText(text: string): string {
	return text.replace(/[‎‏؜⁦-⁩]/g, '').replace(/[  ]/g, ' ')
}
