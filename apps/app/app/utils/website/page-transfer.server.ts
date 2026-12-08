import { isReservedSiteLocaleSlug } from '@repo/common/site-locales'
import { brand } from '@repo/config/brand'
import { z } from 'zod'
import { sanitizeWebsiteContent } from '#app/utils/content-sanitization.server.ts'
import { BLOCK_TYPES, isLockedBlockType } from './block-types.ts'
import { sanitizeEmbedSectionConfig } from './embeds.server.ts'

/**
 * Portable page export and import. The site itself caps neither pages nor
 * sections, so the caps below are the transfer format's own: export refuses
 * (with a specific reason) anything the importer would refuse, and never
 * leaves a page or section out. The file is untrusted on the way in: it is
 * parsed with Zod, capped, limited to known unlocked block types, every
 * section is reshaped to its block's default shape, URLs are limited to safe
 * schemes and markup is stripped (body keeps a safe HTML subset).
 */
export const PAGE_TRANSFER_FORMAT = `${brand.slug}.pages`
export const PAGE_TRANSFER_VERSION = 1
export const PAGE_TRANSFER_MAX_BYTES = 5 * 1024 * 1024
export const PAGE_TRANSFER_MAX_PAGES = 200
export const PAGE_TRANSFER_MAX_SECTIONS = 200
export const PAGE_TRANSFER_MAX_CONFIG_BYTES = 100_000
const MAX_DEPTH = 8
const MAX_ARRAY_ITEMS = 500

export type PageTransferError =
	| 'invalid'
	| 'too_large'
	| 'too_many_pages'
	| 'too_many_sections'
	| 'section_too_large'

const encoder = new TextEncoder()
const byteLength = (value: string) => encoder.encode(value).length

const ExportedSectionSchema = z.object({
	type: z.string().max(40),
	config: z.record(z.string(), z.unknown()),
})

const ExportedPageSchema = z.object({
	title: z.string().max(200),
	slug: z.string().max(200),
	sections: z.array(ExportedSectionSchema),
})

export const PageTransferSchema = z.object({
	format: z.union([
		z.literal(PAGE_TRANSFER_FORMAT),
		z.literal('epic-startup.pages'),
	]),
	version: z.literal(PAGE_TRANSFER_VERSION),
	pages: z.array(ExportedPageSchema).min(1),
})

export type PageTransfer = z.infer<typeof PageTransferSchema>

export type ImportablePage = {
	title: string
	slug: string
	sections: Array<{ type: string; config: string }>
	skippedSections: number
}

export function buildPageTransfer(
	pages: Array<{
		title: string
		slug: string
		sections: Array<{ type: string; config: string; position: number }>
	}>,
): PageTransfer {
	return {
		format: PAGE_TRANSFER_FORMAT,
		version: PAGE_TRANSFER_VERSION,
		pages: pages.map((page) => ({
			title: page.title,
			slug: page.slug,
			sections: [...page.sections]
				.filter((section) => !isLockedBlockType(section.type))
				.sort((a, b) => a.position - b.position)
				.map((section) => ({
					type: section.type,
					config: parseObject(section.config) ?? {},
				})),
		})),
	}
}

/**
 * The limits the importer enforces, checked on the export side so a file the
 * importer would refuse is never produced. Returns the serialized file.
 */
export function serializePageTransfer(
	transfer: PageTransfer,
): { ok: true; json: string } | { ok: false; error: PageTransferError } {
	if (transfer.pages.length === 0) return { ok: false, error: 'invalid' }
	if (transfer.pages.length > PAGE_TRANSFER_MAX_PAGES) {
		return { ok: false, error: 'too_many_pages' }
	}
	for (const page of transfer.pages) {
		if (page.sections.length > PAGE_TRANSFER_MAX_SECTIONS) {
			return { ok: false, error: 'too_many_sections' }
		}
		for (const section of page.sections) {
			if (
				byteLength(JSON.stringify(section.config)) >
				PAGE_TRANSFER_MAX_CONFIG_BYTES
			) {
				return { ok: false, error: 'section_too_large' }
			}
		}
	}
	const json = JSON.stringify(transfer, null, 2)
	if (byteLength(json) > PAGE_TRANSFER_MAX_BYTES) {
		return { ok: false, error: 'too_large' }
	}
	return { ok: true, json }
}

function parseObject(raw: string): Record<string, unknown> | null {
	try {
		const value = JSON.parse(raw) as unknown
		return value && typeof value === 'object' && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null
	} catch {
		return null
	}
}

/**
 * A scheme is only unsafe with its colon. Browsers ignore control characters
 * and spaces inside the scheme, so strip them first. Plain words such as
 * "JavaScript tutorials" are untouched.
 */
const SCRIPT_SCHEME = /^(javascript|vbscript):/i
// Only match URI-shaped data/blob/file values (no space after the colon, and a
// valid RFC 2397 data / blob / file prefix) so ordinary prose like
// "Data: Q1, Q2 results" or "File: /docs/guide" is preserved.
const UNSAFE_URI_SCHEME =
	/^(?:data:(?:[a-z0-9.+-]+\/[a-z0-9.+-]+)?(?:;[a-z0-9.+-]+(?:=[^,;]*)?)*,|blob:(?:https?:\/\/|null\/)|file:\/)/i

export function hasScriptScheme(value: string) {
	return SCRIPT_SCHEME.test(value.replace(/[\u0000- ]/g, ''))
}

function hasUnsafeUriScheme(value: string) {
	if (hasScriptScheme(value)) return true
	// Strip ASCII control chars (which browsers ignore inside URIs) and outer
	// whitespace, but keep internal spaces so prose like "Data: Q1, Q2" does not
	// collapse into a URI.
	const normalized = value.replace(/[\u0000-\u001f\u007f]/g, '').trim()
	return UNSAFE_URI_SCHEME.test(normalized)
}

const SAFE_URL_SCHEMES = new Set(['http', 'https', 'mailto', 'tel'])

/** Absolute http(s), mailto, tel, or a relative address. Anything else is empty. */
export function safeUrl(value: string): string {
	const compact = value.replace(/[\u0000- ]/g, '')
	const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact)
	if (!scheme) return value
	return SAFE_URL_SCHEMES.has(scheme[1]!.toLowerCase()) ? value : ''
}

const URL_KEY = /(url|href|src|link|videoPoster)$/i
const TAG_LIKE = /<\/?[a-z!]/i

function cleanText(key: string, value: string): string {
	if (URL_KEY.test(key)) return safeUrl(value)
	if (hasUnsafeUriScheme(value)) return ''
	if (!TAG_LIKE.test(value)) return value
	if (key === 'body') return sanitizeWebsiteContent(value, true)
	// Plain-text fields lose their markup. Only ampersands are restored: the
	// sanitizer escapes `<` and `>`, and they stay escaped so no raw markup can
	// come back (not even from tags it discarded with a wrapper element).
	return sanitizeWebsiteContent(value, false).replace(/&amp;/g, '&')
}

function typeOf(value: unknown) {
	if (Array.isArray(value)) return 'array'
	if (value === null) return 'null'
	return typeof value
}

/**
 * Reshapes `value` to the shape of `template` (a block's default config):
 * a key present in the template keeps only a value of the same type, arrays
 * stay arrays (their items reshaped to the template's first item when it has
 * one), and strings are cleaned. Keys the template does not know are kept
 * and cleaned, so a newer export still round-trips.
 */
export function shapeValue(
	value: unknown,
	template: unknown,
	key: string,
	depth = 0,
): unknown {
	if (depth > MAX_DEPTH) throw new Error('too_deep')
	if (typeof value === 'string') return cleanText(key, value)
	if (Array.isArray(value)) {
		if (value.length > MAX_ARRAY_ITEMS) throw new Error('too_many_items')
		const itemTemplate = Array.isArray(template) ? template[0] : undefined
		return value.map((item) => shapeValue(item, itemTemplate, key, depth + 1))
	}
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {}
		const shape =
			template && typeof template === 'object' && !Array.isArray(template)
				? (template as Record<string, unknown>)
				: {}
		for (const [childKey, child] of Object.entries(value)) {
			if (childKey === '__proto__' || childKey === 'constructor') continue
			if (
				Object.prototype.hasOwnProperty.call(shape, childKey) &&
				typeOf(child) !== typeOf(shape[childKey])
			) {
				continue
			}
			out[childKey] = shapeValue(child, shape[childKey], childKey, depth + 1)
		}
		return out
	}
	return value
}

export function slugFromTitle(title: string) {
	return (
		title
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 80)
			.replace(/-+$/, '') || 'page'
	)
}

export function uniqueSlug(wanted: string, taken: Set<string>) {
	let base = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(wanted)
		? wanted
		: slugFromTitle(wanted)
	if (isReservedSiteLocaleSlug(base)) base = `${base}-page`
	let candidate = base
	for (let n = 2; taken.has(candidate); n++) candidate = `${base}-${n}`
	taken.add(candidate)
	return candidate
}

export type PageTransferParse =
	| { ok: true; pages: ImportablePage[] }
	| { ok: false; error: PageTransferError }

export function parsePageTransfer(
	raw: string,
	existingSlugs: Iterable<string>,
): PageTransferParse {
	if (byteLength(raw) > PAGE_TRANSFER_MAX_BYTES) {
		return { ok: false, error: 'too_large' }
	}
	let json: unknown
	try {
		json = JSON.parse(raw)
	} catch {
		return { ok: false, error: 'invalid' }
	}
	const parsed = PageTransferSchema.safeParse(json)
	if (!parsed.success) return { ok: false, error: 'invalid' }
	if (parsed.data.pages.length > PAGE_TRANSFER_MAX_PAGES) {
		return { ok: false, error: 'too_many_pages' }
	}
	const taken = new Set(existingSlugs)
	const pages: ImportablePage[] = []
	try {
		for (const page of parsed.data.pages) {
			if (page.sections.length > PAGE_TRANSFER_MAX_SECTIONS) {
				return { ok: false, error: 'too_many_sections' }
			}
			const sections: ImportablePage['sections'] = []
			let skipped = 0
			for (const section of page.sections) {
				if (
					!Object.prototype.hasOwnProperty.call(BLOCK_TYPES, section.type) ||
					isLockedBlockType(section.type)
				) {
					skipped++
					continue
				}
				const template = (
					BLOCK_TYPES as Record<string, { defaultConfig: unknown }>
				)[section.type]!.defaultConfig
				// Keys the file lacked (or had in the wrong shape) fall back to the
				// block's defaults, so the editor never meets a missing array.
				const shaped = shapeValue(section.config, template, '') as Record<
					string,
					unknown
				>
				let config = JSON.stringify({
					...(template as Record<string, unknown>),
					...shaped,
				})
				if (byteLength(config) > PAGE_TRANSFER_MAX_CONFIG_BYTES) {
					return { ok: false, error: 'section_too_large' }
				}
				if (section.type === 'embed') {
					const embed = sanitizeEmbedSectionConfig(config)
					if (!embed.ok) {
						skipped++
						continue
					}
					config = embed.config
				}
				sections.push({ type: section.type, config })
			}
			const title = page.title.trim() || 'Imported page'
			pages.push({
				title,
				slug: uniqueSlug(page.slug.trim() || title, taken),
				sections,
				skippedSections: skipped,
			})
		}
	} catch {
		return { ok: false, error: 'invalid' }
	}
	return { ok: true, pages }
}
