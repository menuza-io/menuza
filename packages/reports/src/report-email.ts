import { escapeXml } from './export.ts'

/**
 * Plain HTML and text for the scheduled report email: one small renderer, no
 * template engine. Pure; every value is escaped, and a link is only ever one
 * of the three the caller names. The email carries the rows of a report the
 * recipient may already read; a scheduled report may not hold a person's name,
 * phone or email (see `personal-fields.ts`).
 */

export type EmailLocale = 'en' | 'ar'

const COPY = {
	en: {
		openReport: 'Open this report',
		downloadCsv: 'Download CSV',
		unsubscribe: 'Unsubscribe from this email',
		because: (org: string) =>
			`You receive this because you are a member of ${org}.`,
		csvNote: 'The CSV link works for 2 days.',
		cut: (n: number, withCsv: boolean) =>
			withCsv
				? `Showing the first ${n} rows. Download the CSV for the rest.`
				: `Showing the first ${n} rows. Open the report for the rest.`,
		noData: 'No data for this period.',
	},
	ar: {
		openReport: 'افتح هذا التقرير',
		downloadCsv: 'تنزيل ملف CSV',
		unsubscribe: 'إلغاء الاشتراك في هذا البريد',
		because: (org: string) => `تصلك هذه الرسالة لأنك عضو في ${org}.`,
		csvNote: 'رابط ملف CSV يعمل لمدة يومين.',
		cut: (n: number, withCsv: boolean) =>
			withCsv
				? `يعرض أول ${n} صفًا. نزّل ملف CSV لبقية الصفوف.`
				: `يعرض أول ${n} صفًا. افتح التقرير لبقية الصفوف.`,
		noData: 'لا توجد بيانات لهذه الفترة.',
	},
} as const

export function emailCopy(locale: EmailLocale) {
	return COPY[locale] ?? COPY.en
}

export type RenderedEmail = { subject: string; html: string; text: string }

const BASE =
	'font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a;'

function wrap(locale: EmailLocale, title: string, body: string) {
	const dir = locale === 'ar' ? 'rtl' : 'ltr'
	return `<!doctype html><html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"><title>${escapeXml(title)}</title></head><body style="margin:0;padding:24px;background:#f6f6f4;${BASE}"><div style="max-width:640px;margin:0 auto;background:#ffffff;border-radius:8px;padding:24px;">${body}</div></body></html>`
}

function footer(
	locale: EmailLocale,
	organizationName: string,
	unsubscribeUrl?: string | null,
) {
	const copy = emailCopy(locale)
	return `<p style="color:#6b6b6b;font-size:12px;margin:24px 0 0;">${escapeXml(copy.because(organizationName))}${
		unsubscribeUrl
			? ` <a href="${escapeXml(unsubscribeUrl)}" style="color:#6b6b6b;">${escapeXml(copy.unsubscribe)}</a>`
			: ''
	}</p>`
}

function links(locale: EmailLocale, reportUrl: string, csvUrl?: string | null) {
	const copy = emailCopy(locale)
	const a = (href: string, text: string) =>
		`<a href="${escapeXml(href)}" style="display:inline-block;margin-inline-end:12px;color:#0b57d0;">${escapeXml(text)}</a>`
	return `<p style="margin:20px 0 0;">${a(reportUrl, copy.openReport)}${
		csvUrl ? a(csvUrl, copy.downloadCsv) : ''
	}</p>${csvUrl ? `<p style="color:#6b6b6b;font-size:12px;margin:4px 0 0;">${escapeXml(copy.csvNote)}</p>` : ''}`
}

export type TableEmailInput = {
	locale: EmailLocale
	organizationName: string
	title: string
	subtitle?: string | null
	/** Header first, as `reportToRows` gives them. */
	rows: string[][]
	maxRows?: number
	reportUrl: string
	csvUrl?: string | null
	unsubscribeUrl?: string | null
}

export const EMAIL_TABLE_MAX_ROWS = 25

export function renderTableEmail(input: TableEmailInput): RenderedEmail {
	const copy = emailCopy(input.locale)
	const max = input.maxRows ?? EMAIL_TABLE_MAX_ROWS
	const [header, ...data] = input.rows
	const shown = data.slice(0, max)
	const cut = data.length > shown.length
	const cell = (tag: 'th' | 'td', value: string) =>
		`<${tag} style="padding:6px 8px;border-top:1px solid #ececec;text-align:start;">${escapeXml(value)}</${tag}>`
	const table =
		header && data.length > 0
			? `<table style="width:100%;border-collapse:collapse;font-size:14px;"><thead><tr>${header.map((h) => cell('th', h)).join('')}</tr></thead><tbody>${shown
					.map((row) => `<tr>${row.map((v) => cell('td', v)).join('')}</tr>`)
					.join('')}</tbody></table>`
			: `<p>${escapeXml(copy.noData)}</p>`
	const body = `<h1 style="font-size:20px;margin:0 0 4px;">${escapeXml(input.title)}</h1><p style="color:#6b6b6b;margin:0 0 16px;">${escapeXml(input.organizationName)}${input.subtitle ? ` · ${escapeXml(input.subtitle)}` : ''}</p>${table}${
		cut
			? `<p style="color:#6b6b6b;font-size:13px;">${escapeXml(copy.cut(max, Boolean(input.csvUrl)))}</p>`
			: ''
	}${links(input.locale, input.reportUrl, input.csvUrl)}${footer(input.locale, input.organizationName, input.unsubscribeUrl)}`
	const text = [
		`${input.title} · ${input.organizationName}`,
		'',
		...(header && data.length > 0
			? [header.join(' | '), ...shown.map((row) => row.join(' | '))]
			: [copy.noData]),
		...(cut ? [copy.cut(max, Boolean(input.csvUrl))] : []),
		'',
		`${copy.openReport}: ${input.reportUrl}`,
		...(input.csvUrl ? [`${copy.downloadCsv}: ${input.csvUrl}`] : []),
		'',
		copy.because(input.organizationName),
		...(input.unsubscribeUrl
			? [`${copy.unsubscribe}: ${input.unsubscribeUrl}`]
			: []),
	].join('\n')
	return {
		subject: `${input.title}: ${input.organizationName}`,
		html: wrap(input.locale, input.title, body),
		text,
	}
}
