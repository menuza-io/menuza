/**
 * The notices the plans, previews and location billing work sends (#323, #322,
 * #128): one in-app notification and one email each, to the people who need to
 * know. Wording is here in English and Arabic (an email has no request
 * language, so the organization's default language picks it). A notice names a
 * feature, a place, a date or a count: never a guest, a card or an amount.
 */

export type PlanNoticeKind =
	| 'feature_ready'
	| 'labs_withdrawn'
	| 'season_resume_soon'
	| 'season_resumed'
	| 'billing_changed'

export const PLAN_NOTICE_NOTIFICATION_TYPE: Record<PlanNoticeKind, string> = {
	feature_ready: 'plan-feature-ready',
	labs_withdrawn: 'plan-labs-withdrawn',
	season_resume_soon: 'plan-season-resume-soon',
	season_resumed: 'plan-season-resumed',
	billing_changed: 'plan-billing-changed',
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
	/** A location's name. */
	locationName?: string
	/** `YYYY-MM-DD`, already in the location's calendar. */
	date?: string
	quantity?: number
	previousQuantity?: number | null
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
		season_resume_soon: (p) => ({
			eyebrow: 'Seasonal pause',
			subject: `${p.locationName} reopens on ${p.date}`,
			headline: `${p.locationName} reopens on ${p.date}`,
			detail: `The seasonal pause for ${p.locationName} ends on ${p.date}. It takes orders and bookings again and is billed again from that day.`,
			actionLabel: 'Open the location',
		}),
		season_resumed: (p) => ({
			eyebrow: 'Seasonal pause',
			subject: `${p.locationName} is open again`,
			headline: `${p.locationName} is open again`,
			detail: `${p.locationName} takes orders and bookings again and is billed again from today.`,
			actionLabel: 'Open the location',
		}),
		billing_changed: (p) => ({
			eyebrow: 'Billing',
			subject: 'Your billed locations changed',
			headline: 'Your billed locations changed',
			detail:
				p.previousQuantity === null || p.previousQuantity === undefined
					? `Your subscription now covers ${p.quantity} live locations. The payment provider prorates the change.`
					: `Your subscription now covers ${p.quantity} live locations (it was ${p.previousQuantity}). The payment provider prorates the change.`,
			actionLabel: 'Open billing',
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
		season_resume_soon: (p) => ({
			eyebrow: 'إيقاف موسمي',
			subject: `${p.locationName} يعاود العمل في ${p.date}`,
			headline: `${p.locationName} يعاود العمل في ${p.date}`,
			detail: `ينتهي الإيقاف الموسمي لـ ${p.locationName} في ${p.date}. سيستقبل الطلبات والحجوزات من جديد وستُحتسب رسومه من جديد ابتداءً من ذلك اليوم.`,
			actionLabel: 'افتح الفرع',
		}),
		season_resumed: (p) => ({
			eyebrow: 'إيقاف موسمي',
			subject: `${p.locationName} يعمل من جديد`,
			headline: `${p.locationName} يعمل من جديد`,
			detail: `${p.locationName} يستقبل الطلبات والحجوزات من جديد وتُحتسب رسومه من جديد ابتداءً من اليوم.`,
			actionLabel: 'افتح الفرع',
		}),
		billing_changed: (p) => ({
			eyebrow: 'الفوترة',
			subject: 'تغيّر عدد الفروع المفوترة',
			headline: 'تغيّر عدد الفروع المفوترة',
			detail:
				p.previousQuantity === null || p.previousQuantity === undefined
					? `اشتراكك يغطي الآن ${p.quantity} فرعًا يعمل. يحتسب مزوّد الدفع الفرق بالتناسب.`
					: `اشتراكك يغطي الآن ${p.quantity} فرعًا يعمل (كان ${p.previousQuantity}). يحتسب مزوّد الدفع الفرق بالتناسب.`,
			actionLabel: 'افتح الفوترة',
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
export function planNoticePath(
	kind: PlanNoticeKind,
	locationId?: string | null,
): string {
	switch (kind) {
		case 'labs_withdrawn':
			return '/settings/labs'
		case 'season_resume_soon':
		case 'season_resumed':
			return locationId
				? `/settings/locations/${encodeURIComponent(locationId)}`
				: '/settings/locations'
		case 'billing_changed':
			return '/settings/billing'
		default:
			return ''
	}
}
