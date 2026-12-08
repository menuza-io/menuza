/**
 * The notices the plans and previews work sends (#323, #322): one in-app notification and one email each, to the people who need to
 * know. Wording is here in English and Arabic (an email has no request
 * language, so the organization's default language picks it). A notice names a
 * feature, a place, a date or a count: never a guest, a card or an amount.
 */

export type PlanNoticeKind = 'feature_ready' | 'labs_withdrawn'

export const PLAN_NOTICE_NOTIFICATION_TYPE: Record<PlanNoticeKind, string> = {
	feature_ready: 'plan-feature-ready',
	labs_withdrawn: 'plan-labs-withdrawn',
}

export function planNoticeKindFromNotificationType(
	type: unknown,
): PlanNoticeKind | null {
	for (const [kind, value] of Object.entries(PLAN_NOTICE_NOTIFICATION_TYPE)) {
		if (value === type) return kind as PlanNoticeKind
	}
	return null
}

export type PlanNoticeParams = {
	/** A feature or preview title (Menuza's own words). */
	title?: string
	/** A withdrawal note Menuza wrote. */
	notice?: string | null
}

export type PlanNoticeLocale = 'en' | 'ar'

export function planNoticeLocale(
	locale: string | null | undefined,
): PlanNoticeLocale {
	return locale?.toLowerCase().startsWith('ar') ? 'ar' : 'en'
}

export type PlanNoticeCopy = {
	eyebrow: string
	subject: string
	headline: string
	detail: string
	actionLabel: string
}

const COPY: Record<
	PlanNoticeLocale,
	Record<PlanNoticeKind, (p: PlanNoticeParams) => PlanNoticeCopy>
> = {
	en: {
		feature_ready: (p) => ({
			eyebrow: 'Now available',
			subject: `${p.title} is ready for your restaurant`,
			headline: `${p.title} is ready`,
			detail: `You asked us to tell you when ${p.title} opens. It is turned on for your restaurant now.`,
			actionLabel: 'Open Menuza',
		}),
		labs_withdrawn: (p) => ({
			eyebrow: 'Labs',
			subject: `The ${p.title} preview has ended`,
			headline: `The ${p.title} preview has ended`,
			detail:
				p.notice ??
				'We have ended this preview and turned it off for your restaurant. Everything you entered is kept.',
			actionLabel: 'Open Labs',
		}),
	},
	ar: {
		feature_ready: (p) => ({
			eyebrow: 'متاح الآن',
			subject: `${p.title} جاهز لمطعمك`,
			headline: `${p.title} جاهز`,
			detail: `طلبت منا إخبارك عندما يتوفر ${p.title}. تم تشغيله الآن لمطعمك.`,
			actionLabel: 'افتح منزا',
		}),
		labs_withdrawn: (p) => ({
			eyebrow: 'المختبر',
			subject: `انتهت المعاينة: ${p.title}`,
			headline: `انتهت معاينة ${p.title}`,
			detail:
				p.notice ?? 'أنهينا هذه المعاينة وأوقفناها لمطعمك. كل ما أدخلته محفوظ.',
			actionLabel: 'افتح المختبر',
		}),
	},
}

export function planNoticeCopy(
	kind: PlanNoticeKind,
	params: PlanNoticeParams,
	locale: PlanNoticeLocale,
): PlanNoticeCopy {
	return COPY[locale][kind](params)
}

/** Where the notice's button goes, relative to the organization. */
export function planNoticePath(kind: PlanNoticeKind): string {
	switch (kind) {
		case 'labs_withdrawn':
			return '/settings/labs'
		default:
			return ''
	}
}
