import { type ModuleKey } from '@repo/common/modules'

/**
 * Branded previews of a locked feature (#326): an SVG image built from the
 * restaurant's own logo, colours and dish names, with sample names only. No
 * guest data is read or drawn; the renderer takes a plain `PreviewInput` so
 * nothing about a guest can reach it. With no logo and no dishes yet it draws
 * the neutral illustration instead.
 */

export const PREVIEW_KINDS = [
	'app_home',
	'loyalty_wallet',
	'gift_card',
	'receipt',
	'campaign_email',
	'booking',
	'qr_card',
	'coupon',
	'schedule',
	'stock',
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
	reservations: 'booking',
	staffing: 'schedule',
	inventory: 'stock',
	loyalty: 'loyalty_wallet',
	discounts: 'coupon',
	qr_ordering: 'qr_card',
	print_shop: 'receipt',
}

export type PreviewLocale = 'en' | 'ar'

export type PreviewInput = {
	kind: PreviewKind
	locale: PreviewLocale
	organizationName: string
	/** A data URI of the logo, or null when there is none (or it could not be read). */
	logoDataUri: string | null
	/** Up to three dish names from the published menu. */
	dishes: string[]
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
const NEUTRAL_DISHES = ['House special', 'Seasonal plate', 'Fresh dessert']

const LABELS: Record<
	PreviewLocale,
	Record<
		| 'sample'
		| 'yourRestaurant'
		| 'orderAgain'
		| 'points'
		| 'nextReward'
		| 'giftCard'
		| 'thankYou'
		| 'scanToReview'
		| 'weekAt'
		| 'orderNow'
		| 'tableFor'
		| 'confirmed'
		| 'scanToOrder'
		| 'freeDessert'
		| 'code'
		| 'thisWeek'
		| 'low'
		| 'onHand',
		string
	>
> = {
	en: {
		sample: 'Sample',
		yourRestaurant: 'Your restaurant',
		orderAgain: 'Order again',
		points: 'points',
		nextReward: 'Next reward',
		giftCard: 'Gift card',
		thankYou: 'Thank you',
		scanToReview: 'Scan to leave a review',
		weekAt: 'This week at',
		orderNow: 'Order now',
		tableFor: 'Table for 2',
		confirmed: 'Booking confirmed',
		scanToOrder: 'Scan to order',
		freeDessert: 'Free dessert',
		code: 'Code',
		thisWeek: 'This week',
		low: 'Low',
		onHand: 'On hand',
	},
	ar: {
		sample: 'نموذج',
		yourRestaurant: 'مطعمك',
		orderAgain: 'اطلب مرة أخرى',
		points: 'نقطة',
		nextReward: 'المكافأة التالية',
		giftCard: 'بطاقة هدية',
		thankYou: 'شكرًا لك',
		scanToReview: 'امسح لترك تقييم',
		weekAt: 'هذا الأسبوع في',
		orderNow: 'اطلب الآن',
		tableFor: 'طاولة لشخصين',
		confirmed: 'تم تأكيد الحجز',
		scanToOrder: 'امسح للطلب',
		freeDessert: 'حلوى مجانية',
		code: 'الرمز',
		thisWeek: 'هذا الأسبوع',
		low: 'منخفض',
		onHand: 'المتوفر',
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

/** Branded unless there is neither a logo nor a dish to draw. */
export function isNeutralPreview(input: {
	logoDataUri: string | null
	dishes: readonly string[]
}): boolean {
	return !input.logoDataUri && input.dishes.length === 0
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
	const dishes = (neutral ? NEUTRAL_DISHES : raw.dishes.slice(0, 3)).map((d) =>
		clip(d, 24),
	)
	while (dishes.length < 3) dishes.push(NEUTRAL_DISHES[dishes.length]!)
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
		case 'gift_card':
			body = `<rect x="40" y="84" width="${W - 80}" height="170" rx="18" fill="${c.primary}"/><text x="${edge(64)}" y="130" text-anchor="${anchor}" font-size="22" font-weight="700" fill="${c.primaryForeground}">${escapeXml(L.giftCard)}</text><text x="${edge(64)}" y="226" text-anchor="${anchor}" font-size="15" letter-spacing="2" fill="${c.primaryForeground}">GIFT-4F7K-92QX</text>`
			break
		case 'receipt':
			body = `${card(120, 74, W - 240, 206)}<text x="${W / 2}" y="102" text-anchor="middle" font-size="14" font-weight="700" fill="${c.foreground}">${escapeXml(name)}</text><text x="144" y="130" font-size="12" fill="${c.foreground}">1 × ${escapeXml(dishes[0]!)}</text><text x="144" y="150" font-size="12" fill="${c.foreground}">2 × ${escapeXml(dishes[1]!)}</text>${qrPattern(W / 2 - 28, 168, 56, c.foreground)}<text x="${W / 2}" y="250" text-anchor="middle" font-size="11" fill="${c.mutedForeground}">${escapeXml(L.scanToReview)}</text>`
			break
		case 'campaign_email':
			body = `${card(24, 78, W - 48, 198)}<text x="${edge(40)}" y="112" text-anchor="${anchor}" font-size="17" font-weight="700" fill="${c.foreground}">${escapeXml(L.weekAt)} ${escapeXml(name)}</text>${row(144, dishes[0]!)}${row(168, dishes[1]!)}${row(192, dishes[2]!)}${button(220, L.orderNow)}`
			break
		case 'booking':
			body = `${card(24, 84, W - 48, 170)}<text x="${edge(44)}" y="122" text-anchor="${anchor}" font-size="16" font-weight="700" fill="${c.primary}">${escapeXml(L.confirmed)}</text><text x="${edge(44)}" y="156" text-anchor="${anchor}" font-size="22" font-weight="700" fill="${c.foreground}">${escapeXml(L.tableFor)}</text><text x="${edge(44)}" y="186" text-anchor="${anchor}" font-size="14" fill="${c.mutedForeground}">${SAMPLE_NAMES[0]} · 7:30 PM</text>`
			break
		case 'qr_card':
			body = `${card(150, 74, W - 300, 206)}${qrPattern(W / 2 - 48, 94, 96, c.foreground)}<text x="${W / 2}" y="224" text-anchor="middle" font-size="15" font-weight="700" fill="${c.foreground}">${escapeXml(L.scanToOrder)}</text><text x="${W / 2}" y="246" text-anchor="middle" font-size="12" fill="${c.mutedForeground}">${escapeXml(dishes[0]!)}</text>`
			break
		case 'coupon':
			body = `<rect x="40" y="90" width="${W - 80}" height="150" rx="16" fill="${c.card}" stroke="${c.primary}" stroke-width="2" stroke-dasharray="8 6"/><text x="${W / 2}" y="144" text-anchor="middle" font-size="26" font-weight="700" fill="${c.primary}">${escapeXml(L.freeDessert)}</text><text x="${W / 2}" y="176" text-anchor="middle" font-size="13" fill="${c.mutedForeground}">${escapeXml(dishes[2]!)}</text><text x="${W / 2}" y="214" text-anchor="middle" font-size="15" letter-spacing="2" fill="${c.foreground}">${escapeXml(L.code)} THANKS</text>`
			break
		case 'schedule':
			body = `${card(24, 80, W - 48, 196)}<text x="${edge(40)}" y="110" text-anchor="${anchor}" font-size="13" fill="${c.mutedForeground}">${escapeXml(L.thisWeek)}</text>${SAMPLE_NAMES.map((n, i) => row(140 + i * 34, n, i === 1 ? '5 – 11 PM' : '11 AM – 5 PM')).join('')}`
			break
		case 'stock':
			body = `${card(24, 80, W - 48, 196)}${[
				['Tomatoes', L.low],
				['Flour', L.onHand],
				['Olive oil', L.onHand],
			]
				.map(([n, s], i) => row(116 + i * 38, n!, s))
				.join('')}`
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
