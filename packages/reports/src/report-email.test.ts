import { describe, expect, it } from 'vitest'
import { EMAIL_TABLE_MAX_ROWS, renderTableEmail } from './report-email.ts'

const base = {
	locale: 'en' as const,
	organizationName: 'Acme <b>',
	title: 'Weekly',
	reportUrl: 'https://app.example.test/r',
	unsubscribeUrl: 'https://app.example.test/u?a=1&b=2',
}

describe('renderTableEmail', () => {
	it('escapes every value and keeps the links it was given', () => {
		const out = renderTableEmail({
			...base,
			rows: [['Name'], ['<script>alert(1)</script>']],
			csvUrl: 'https://t.example.test/c?t=x&y=1',
		})
		expect(out.html).not.toContain('<script>')
		expect(out.html).toContain('&lt;script&gt;')
		expect(out.html).toContain('Acme &lt;b&gt;')
		expect(out.html).toContain('a=1&amp;b=2')
		expect(out.text).toContain('Download CSV: https://t.example.test')
	})

	it('cuts a long table and says so', () => {
		const rows = [
			['n'],
			...Array.from({ length: EMAIL_TABLE_MAX_ROWS + 5 }, (_, i) => [`r${i}`]),
		]
		const out = renderTableEmail({ ...base, rows })
		expect(out.text).toContain(`first ${EMAIL_TABLE_MAX_ROWS} rows`)
		expect(out.text).not.toContain(`r${EMAIL_TABLE_MAX_ROWS}`)
	})

	it('only points at a CSV download when there is one', () => {
		const rows = [
			['n'],
			...Array.from({ length: EMAIL_TABLE_MAX_ROWS + 5 }, (_, i) => [`r${i}`]),
		]
		const withCsv = renderTableEmail({
			...base,
			rows,
			csvUrl: 'https://t.example.test/reports/csv/o?t=x',
		})
		expect(withCsv.text).toContain('Download the CSV for the rest')
		const withoutCsv = renderTableEmail({ ...base, rows, csvUrl: null })
		expect(withoutCsv.text).not.toContain('CSV')
		expect(withoutCsv.html).not.toContain('CSV')
		expect(withoutCsv.text).toContain('Open the report for the rest')
	})

	it('says so for an empty report and renders Arabic right to left', () => {
		const out = renderTableEmail({ ...base, locale: 'ar', rows: [['n']] })
		expect(out.html).toContain('dir="rtl"')
		expect(out.text).toContain('لا توجد بيانات')
	})
})
