import { type ModuleKey } from '@repo/common/modules'

/**
 * Branded previews of a locked feature (#326): an SVG image built from the
 * restaurant's own logo, colours and name, with sample dishes and names only. No
 * guest data is read or drawn; the renderer takes a plain `PreviewInput` so
 * nothing about a guest can reach it. With no logo and no theme yet it draws
 * the neutral illustration instead.
 */

export const PREVIEW_KINDS = [
	'app_home',
	'loyalty_wallet',
	'receipt',
	'campaign_email',
	'schedule',
] as const
export type PreviewKind = (typeof PREVIEW_KINDS)[number]

export function isPreviewKind(value: unknown): value is PreviewKind {
	return (
		typeof value === 'string' &&
		(PREVIEW_KINDS as readonly string[]).includes(value)
	)
}

/** The preview each module shows by default. */
export const MODULE_PREVIEW_KIND: Record<ModuleKey, PreviewKind> = {
	staffing: 'schedule',
	loyalty: 'loyalty_wallet',
	print_shop: 'receipt',
}

export type PreviewLocale = 'en' | 'ar'

export type PreviewInput = {
	kind: PreviewKind
	locale: PreviewLocale
	organizationName: string
	/** A data URI of the logo, or null when there is none (or it could not be read). */
	logoDataUri: string | null
	/** Whether the restaurant has a published theme of its own. */
	hasTheme?: boolean
	colors: {
		background: string
		card: string
		foreground: string
		mutedForeground: string
		primary: string
		primaryForeground: string
		border: string
	}
}

/** The only people a preview ever shows. */
export const SAMPLE_NAMES = ['Alex', 'Sam', 'Jo'] as const

const NEUTRAL_COLORS: PreviewInput['colors'] = {
	background: '#F4F4F5',
	card: '#FFFFFF',
	foreground: '#18181B',
	mutedForeground: '#71717A',
	primary: '#52525B',
	primaryForeground: '#FFFFFF',
	border: '#E4E4E7',
}
/** The only dishes a preview ever shows: sample names, never the real menu. */
const SAMPLE_DISHES = ['House special', 'Seasonal plate', 'Fresh dessert']

const LABELS: Record<
	PreviewLocale,
	Record<
		| 'sample'
		| 'yourRestaurant'
		| 'orderAgain'
		| 'points'
		| 'nextReward'
		| 'thankYou'
		| 'scanToReview'
		| 'weekAt'
		| 'orderNow'
		| 'thisWeek',
		string
	>
> = {
	en: {
		sample: 'Sample',
		yourRestaurant: 'Your restaurant',
		orderAgain: 'Order again',
		points: 'points',
		nextReward: 'Next reward',
		thankYou: 'Thank you',
		scanToReview: 'Scan to leave a review',
		weekAt: 'This week at',
		orderNow: 'Order now',
		thisWeek: 'This week',
	},
	ar: {
		sample: 'نموذج',
		yourRestaurant: 'مطعمك',
		orderAgain: 'اطلب مرة أخرى',
		points: 'نقطة',
		nextReward: 'المكافأة التالية',
		thankYou: 'شكرًا لك',
		scanToReview: 'امسح لترك تقييم',
		weekAt: 'هذا الأسبوع في',
		orderNow: 'اطلب الآن',
		thisWeek: 'هذا الأسبوع',
	},
}

const HEX = /^#[0-9a-f]{6}$/i

function color(value: string | undefined, fallback: string): string {
	return value && HEX.test(value) ? value : fallback
}

export function escapeXml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;')
}

function clip(text: string, max: number): string {
	const clean = text.replace(/\s+/g, ' ').trim()
	return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

/** Branded as soon as there is a logo or a published theme to draw. */
export function isNeutralPreview(input: {
	logoDataUri: string | null
	hasTheme?: boolean
}): boolean {
	return !input.logoDataUri && !input.hasTheme
}

const W = 480
const H = 300

function qrPattern(x: number, y: number, size: number, fill: string) {
	// A fixed decorative pattern, not a real code: previews never carry one.
	const cells = [
		'1110101',
		'1010011',
		'1110110',
		'0001001',
		'1101011',
		'0111100',
		'1011101',
	]
	const step = size / cells.length
	let out = ''
	cells.forEach((row, r) => {
		;[...row].forEach((bit, c) => {
			if (bit === '1') {
				out += `<rect x="${(x + c * step).toFixed(1)}" y="${(y + r * step).toFixed(1)}" width="${step.toFixed(1)}" height="${step.toFixed(1)}" fill="${fill}"/>`
			}
		})
	})
	return out
}

export function renderPreviewSvg(raw: PreviewInput): string {
	const neutral = isNeutralPreview(raw)
	const c = neutral
		? NEUTRAL_COLORS
		: {
				background: color(raw.colors.background, NEUTRAL_COLORS.background),
				card: color(raw.colors.card, NEUTRAL_COLORS.card),
				foreground: color(raw.colors.foreground, NEUTRAL_COLORS.foreground),
				mutedForeground: color(
					raw.colors.mutedForeground,
					NEUTRAL_COLORS.mutedForeground,
				),
				primary: color(raw.colors.primary, NEUTRAL_COLORS.primary),
				primaryForeground: color(
					raw.colors.primaryForeground,
					NEUTRAL_COLORS.primaryForeground,
				),
				border: color(raw.colors.border, NEUTRAL_COLORS.border),
			}
	const L = LABELS[raw.locale] ?? LABELS.en
	const name = neutral
		? L.yourRestaurant
		: clip(raw.organizationName || L.yourRestaurant, 28)
	const dishes = SAMPLE_DISHES
	const rtl = raw.locale === 'ar'
	const anchor = rtl ? 'end' : 'start'
	const edge = (offset: number) => (rtl ? W - offset : offset)
	const logo =
		!neutral && raw.logoDataUri
			? `<clipPath id="lc"><circle cx="${edge(48)}" cy="44" r="20"/></clipPath><image href="${escapeXml(raw.logoDataUri)}" x="${edge(48) - 20}" y="24" width="40" height="40" preserveAspectRatio="xMidYMid slice" clip-path="url(#lc)"/>`
			: `<circle cx="${edge(48)}" cy="44" r="20" fill="${c.primary}"/><text x="${edge(48)}" y="51" text-anchor="middle" font-size="20" font-weight="700" fill="${c.primaryForeground}">${escapeXml(([...name][0] ?? '?').toUpperCase())}</text>`
	const header = `${logo}<text x="${edge(78)}" y="50" text-anchor="${anchor}" font-size="18" font-weight="700" fill="${c.foreground}">${escapeXml(name)}</text>`
	const tag = `<text x="${edge(16)}" y="${H - 12}" text-anchor="${anchor}" font-size="11" fill="${c.mutedForeground}">${escapeXml(L.sample)}</text>`
	const card = (x: number, y: number, w: number, h: number) =>
		`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${c.card}" stroke="${c.border}"/>`
	const row = (y: number, text: string, right?: string) =>
		`<text x="${edge(36)}" y="${y}" text-anchor="${anchor}" font-size="14" fill="${c.foreground}">${escapeXml(text)}</text>${
			right
				? `<text x="${edge(W - 36)}" y="${y}" text-anchor="${rtl ? 'start' : 'end'}" font-size="13" fill="${c.mutedForeground}">${escapeXml(right)}</text>`
				: ''
		}`
	const button = (y: number, text: string) =>
		`<rect x="36" y="${y}" width="${W - 72}" height="36" rx="18" fill="${c.primary}"/><text x="${W / 2}" y="${y + 23}" text-anchor="middle" font-size="14" font-weight="600" fill="${c.primaryForeground}">${escapeXml(text)}</text>`

	let body = ''
	switch (raw.kind) {
		case 'app_home':
			body = `${card(24, 80, W - 48, 196)}${row(116, dishes[0]!, '›')}${row(148, dishes[1]!, '›')}${row(180, dishes[2]!, '›')}${button(204, L.orderAgain)}`
			break
		case 'loyalty_wallet':
			body = `<rect x="24" y="84" width="${W - 48}" height="150" rx="16" fill="${c.primary}"/><text x="${edge(44)}" y="130" text-anchor="${anchor}" font-size="30" font-weight="700" fill="${c.primaryForeground}">240 ${escapeXml(L.points)}</text><rect x="44" y="150" width="${W - 88}" height="10" rx="5" fill="${c.primaryForeground}" fill-opacity="0.3"/><rect x="44" y="150" width="${Math.round((W - 88) * 0.8)}" height="10" rx="5" fill="${c.primaryForeground}"/><text x="${edge(44)}" y="198" text-anchor="${anchor}" font-size="14" fill="${c.primaryForeground}">${escapeXml(L.nextReward)}: ${escapeXml(dishes[2]!)}</text>`
			break
		case 'receipt':
			body = `${card(120, 74, W - 240, 206)}<text x="${W / 2}" y="102" text-anchor="middle" font-size="14" font-weight="700" fill="${c.foreground}">${escapeXml(name)}</text><text x="144" y="130" font-size="12" fill="${c.foreground}">1 × ${escapeXml(dishes[0]!)}</text><text x="144" y="150" font-size="12" fill="${c.foreground}">2 × ${escapeXml(dishes[1]!)}</text>${qrPattern(W / 2 - 28, 168, 56, c.foreground)}<text x="${W / 2}" y="250" text-anchor="middle" font-size="11" fill="${c.mutedForeground}">${escapeXml(L.scanToReview)}</text>`
			break
		case 'campaign_email':
			body = `${card(24, 78, W - 48, 198)}<text x="${edge(40)}" y="112" text-anchor="${anchor}" font-size="17" font-weight="700" fill="${c.foreground}">${escapeXml(L.weekAt)} ${escapeXml(name)}</text>${row(144, dishes[0]!)}${row(168, dishes[1]!)}${row(192, dishes[2]!)}${button(220, L.orderNow)}`
			break
		case 'schedule':
			body = `${card(24, 80, W - 48, 196)}<text x="${edge(40)}" y="110" text-anchor="${anchor}" font-size="13" fill="${c.mutedForeground}">${escapeXml(L.thisWeek)}</text>${SAMPLE_NAMES.map((n, i) => row(140 + i * 34, n, i === 1 ? '5 – 11 PM' : '11 AM – 5 PM')).join('')}`
			break
	}

	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" data-variant="${neutral ? 'neutral' : 'branded'}" data-kind="${raw.kind}" direction="${rtl ? 'rtl' : 'ltr'}" font-family="system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"><rect width="${W}" height="${H}" rx="18" fill="${c.background}"/>${header}${body}${tag}</svg>`
}

/**
 * Approved claims shown next to a preview. Each is plain wording with no
 * number, and each names where it comes from; nothing here is invented.
 */
export type PreviewClaim = { kind: PreviewKind; text: string; source: string }

export const PREVIEW_CLAIMS: readonly PreviewClaim[] = [
	{
		kind: 'app_home',
		text: 'Guests with the app reorder more often.',
		source: 'Issue #326 approved wording',
	},
	{
		kind: 'loyalty_wallet',
		text: 'Rewards give guests a reason to come back.',
		source: 'Issue #326 approved wording',
	},
]

export function claimForPreview(kind: PreviewKind): PreviewClaim | null {
	return PREVIEW_CLAIMS.find((claim) => claim.kind === kind) ?? null
}
