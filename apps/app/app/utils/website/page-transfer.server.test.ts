import { describe, expect, it } from 'vitest'
import {
	buildPageTransfer,
	hasScriptScheme,
	PAGE_TRANSFER_FORMAT,
	PAGE_TRANSFER_MAX_PAGES,
	PAGE_TRANSFER_MAX_SECTIONS,
	parsePageTransfer,
	safeUrl,
	serializePageTransfer,
	slugFromTitle,
	uniqueSlug,
} from './page-transfer.server.ts'

const wrap = (pages: unknown) =>
	JSON.stringify({ format: PAGE_TRANSFER_FORMAT, version: 1, pages })

function importSection(type: string, config: Record<string, unknown>) {
	const result = parsePageTransfer(
		wrap([{ title: 'T', slug: 't', sections: [{ type, config }] }]),
		[],
	)
	if (!result.ok) return result
	const section = result.pages[0]!.sections[0]
	return section
		? (JSON.parse(section.config) as Record<string, unknown>)
		: null
}

describe('page transfer', () => {
	it('exports in order and leaves out locked chrome', () => {
		const out = buildPageTransfer([
			{
				title: 'A',
				slug: 'a',
				sections: [
					{ type: 'footer', config: '{}', position: 9 },
					{ type: 'faq', config: '{"x":2}', position: 2 },
					{ type: 'hero', config: '{"x":1}', position: 1 },
				],
			},
		])
		expect(out.pages[0]!.sections.map((s) => s.type)).toEqual(['hero', 'faq'])
	})

	it('round-trips', () => {
		const out = buildPageTransfer([
			{
				title: 'About',
				slug: 'about',
				sections: [{ type: 'hero', config: '{"heading":"Hi"}', position: 0 }],
			},
		])
		const serialized = serializePageTransfer(out)
		expect(serialized.ok).toBe(true)
		const parsed = parsePageTransfer(serialized.ok ? serialized.json : '', [])
		expect(parsed).toMatchObject({
			ok: true,
			pages: [{ slug: 'about', sections: [{ type: 'hero' }] }],
		})
	})

	it('rejects bad json, wrong format and oversize files', () => {
		expect(parsePageTransfer('nope', [])).toEqual({
			ok: false,
			error: 'invalid',
		})
		expect(parsePageTransfer('{"format":"x"}', [])).toEqual({
			ok: false,
			error: 'invalid',
		})
		expect(parsePageTransfer(' '.repeat(5 * 1024 * 1024 + 1), [])).toEqual({
			ok: false,
			error: 'too_large',
		})
	})

	it('export refuses what the importer would refuse, with a specific reason', () => {
		const page = { title: 'P', slug: 'p', sections: [] }
		const many = buildPageTransfer(
			Array.from({ length: PAGE_TRANSFER_MAX_PAGES + 1 }, (_, i) => ({
				...page,
				slug: `p${i}`,
			})),
		)
		expect(serializePageTransfer(many)).toEqual({
			ok: false,
			error: 'too_many_pages',
		})
		const sections = Array.from(
			{ length: PAGE_TRANSFER_MAX_SECTIONS + 1 },
			(_, i) => ({
				type: 'faq',
				config: '{}',
				position: i,
			}),
		)
		expect(
			serializePageTransfer(buildPageTransfer([{ ...page, sections }])),
		).toEqual({ ok: false, error: 'too_many_sections' })
		const big = buildPageTransfer([
			{
				...page,
				sections: [
					{
						type: 'content',
						config: JSON.stringify({ body: 'x'.repeat(100_001) }),
						position: 0,
					},
				],
			},
		])
		expect(serializePageTransfer(big)).toEqual({
			ok: false,
			error: 'section_too_large',
		})
	})

	it('import refuses too many pages, sections and oversize sections instead of dropping them', () => {
		const pages = Array.from(
			{ length: PAGE_TRANSFER_MAX_PAGES + 1 },
			(_, i) => ({
				title: 'P',
				slug: `p${i}`,
				sections: [],
			}),
		)
		expect(parsePageTransfer(wrap(pages), [])).toEqual({
			ok: false,
			error: 'too_many_pages',
		})
		const sections = Array.from(
			{ length: PAGE_TRANSFER_MAX_SECTIONS + 1 },
			() => ({
				type: 'faq',
				config: {},
			}),
		)
		expect(
			parsePageTransfer(wrap([{ title: 'P', slug: 'p', sections }]), []),
		).toEqual({ ok: false, error: 'too_many_sections' })
		expect(importSection('content', { body: 'x'.repeat(100_001) })).toEqual({
			ok: false,
			error: 'section_too_large',
		})
	})

	it('counts the sizes in UTF-8 bytes', () => {
		// 40,000 three-byte characters are 40,000 string units but 120,000 bytes.
		expect(importSection('content', { title: '€'.repeat(40_000) })).toEqual({
			ok: false,
			error: 'section_too_large',
		})
	})

	it('drops unknown and locked types and counts them', () => {
		const result = parsePageTransfer(
			wrap([
				{
					title: 'T',
					slug: 't',
					sections: [
						{ type: 'header', config: {} },
						{ type: 'nope', config: {} },
						{ type: 'content', config: { body: 'ok' } },
					],
				},
			]),
			[],
		)
		expect(result.ok && result.pages[0]!.sections).toHaveLength(1)
		expect(result.ok && result.pages[0]!.skippedSections).toBe(2)
	})

	it('only blanks a script scheme that has its colon', () => {
		expect(hasScriptScheme(' JaVa\nScript:alert(1)')).toBe(true)
		expect(hasScriptScheme('vbscript:x')).toBe(true)
		expect(hasScriptScheme('JavaScript tutorials for kids')).toBe(false)
		const config = importSection('content', {
			title: 'JavaScript tutorials',
			ctaUrl: 'javascript:alert(1)',
		}) as Record<string, string>
		expect(config.title).toBe('JavaScript tutorials')
		expect(config.ctaUrl).toBe('')
	})

	it('keeps only safe URL schemes in URL-like keys', () => {
		expect(safeUrl('https://x.test/a')).toBe('https://x.test/a')
		expect(safeUrl('mailto:a@b.test')).toBe('mailto:a@b.test')
		expect(safeUrl('tel:+1555')).toBe('tel:+1555')
		expect(safeUrl('/menu')).toBe('/menu')
		expect(safeUrl('#top')).toBe('#top')
		expect(safeUrl('data:image/svg+xml,<svg onload=alert(1)>')).toBe('')
		expect(safeUrl('data:text/html,<b>')).toBe('')
		expect(safeUrl('file:///etc/passwd')).toBe('')
		const config = importSection('content', {
			imageUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
			image: 'data:text/html,<script>alert(1)</script>',
			poster: 'blob:https://evil.test/abc',
			video: 'DaTa:text/html,<b>x</b>',
			videoPoster: 'data:;charset=utf-8,<b>x</b>',
			icon: 'star:solid',
			logo: 'Acme: Inc',
			background: 'file:/etc/passwd',
			extraData: 'data:,<b>bad</b>',
			extraDataParam: 'data:;charset=utf-8;base64,PHN2Zz4=',
			extraScript: 'java\nscript:alert(1)',
			extraBlob: 'blob:https://evil.test/123',
			note: 'Note: open daily',
			summary: 'Data: Q1, Q2 results',
			fileNote: 'File: /docs/guide',
			blobNote: 'Blob: https://example.com',
		}) as Record<string, string>
		expect(config.imageUrl).toBe('')
		expect(config.image).toBe('')
		expect(config.poster).toBe('')
		expect(config.video).toBe('')
		expect(config.videoPoster).toBe('')
		expect(config.icon).toBe('star:solid')
		expect(config.logo).toBe('Acme: Inc')
		expect(config.background).toBe('')
		expect(config.extraData).toBe('')
		expect(config.extraDataParam).toBe('')
		expect(config.extraScript).toBe('')
		expect(config.extraBlob).toBe('')
		expect(config.note).toBe('Note: open daily')
		expect(config.summary).toBe('Data: Q1, Q2 results')
		expect(config.fileNote).toBe('File: /docs/guide')
		expect(config.blobNote).toBe('Blob: https://example.com')
	})

	it('accepts legacy epic-startup.pages format on import', () => {
		const raw = JSON.stringify({
			format: 'epic-startup.pages',
			version: 1,
			pages: [{ title: 'Home', slug: 'home', sections: [] }],
		})
		const result = parsePageTransfer(raw, [])
		expect(result.ok).toBe(true)
	})

	it('strips markup from text fields and keeps a safe subset in body', () => {
		const config = importSection('content', {
			title: 'Hello <img src=x onerror=alert(1)> world & more',
			body: '<p>Hi</p><script>alert(1)</script><a href="javascript:x">l</a>',
		}) as Record<string, string>
		expect(config.title).not.toContain('<')
		expect(config.title).toContain('world & more')
		expect(config.body).toContain('<p>Hi</p>')
		expect(config.body).not.toContain('script')
		expect(config.body).not.toContain('javascript')
	})

	it('never restores raw markup that the sanitizer escaped', () => {
		const config = importSection('content', {
			title: '<textarea><img src=x onerror=alert(1)></textarea>',
			subtitle: 'Fish &amp; chips <b>now</b>',
		}) as Record<string, string>
		expect(config.title).not.toContain('<')
		expect(config.subtitle).not.toContain('<')
		expect(config.subtitle).toContain('Fish & chips')
	})

	it('reshapes wrong-typed values to the block shape', () => {
		const gallery = importSection('gallery', {
			images: 42,
			columns: 'wide',
		}) as Record<string, unknown>
		expect(Array.isArray(gallery.images)).toBe(true)
		expect(gallery.columns).toBe(3)
		const faq = importSection('faq', { items: { q: 1 } }) as Record<
			string,
			unknown
		>
		expect(Array.isArray(faq.items)).toBe(true)
	})

	it('refuses deep nesting', () => {
		let deep: unknown = 'x'
		for (let i = 0; i < 12; i++) deep = { n: deep }
		expect(importSection('content', { extra: deep })).toEqual({
			ok: false,
			error: 'invalid',
		})
	})

	it('drops an embed that is not allowlisted', () => {
		const r = parsePageTransfer(
			wrap([
				{
					title: 'T',
					slug: 't',
					sections: [{ type: 'embed', config: { provider: 'evil', ids: {} } }],
				},
			]),
			[],
		)
		expect(r.ok && r.pages[0]!.sections).toHaveLength(0)
	})

	it('makes slugs unique and valid', () => {
		const taken = new Set(['home'])
		expect(uniqueSlug('home', taken)).toBe('home-2')
		expect(uniqueSlug('home', taken)).toBe('home-3')
		expect(uniqueSlug('Our Menu!', taken)).toBe('our-menu')
		expect(uniqueSlug('en', new Set())).toBe('en-page')
	})

	it('trims a hyphen left by truncation before the fallback', () => {
		const title = `${'a'.repeat(79)} bbb`
		expect(slugFromTitle(title)).toBe('a'.repeat(79))
		expect(slugFromTitle('!!!')).toBe('page')
	})
})
