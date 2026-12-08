import {
	and,
	db,
	eq,
	isNull,
	Notification,
	Organization,
	OrganizationRole,
	User,
	UserOrganization,
} from '@repo/database'
import { StaffingAlertEmail, sendEmail } from '@repo/email'
import { createElement } from 'react'
import { ENV } from 'varlock/env'
import { orgDefaultLocale } from '#app/utils/location-name.server.ts'
import {
	PLAN_NOTICE_NOTIFICATION_TYPE,
	planNoticeCopy,
	planNoticeLocale,
	planNoticePath,
	type PlanNoticeKind,
	type PlanNoticeParams,
} from './copy.ts'

export type NoticeRecipient = { userId: string; email: string }
const MAX_OWNERS = 5

export type NoticeDeps = { sendEmail: typeof sendEmail }
const defaultDeps: NoticeDeps = { sendEmail }

/**
 * The owners of an organization: active members with the built-in admin role,
 * not banned, with an address (a sign-in needs a verified one).
 */
export async function resolveOrganizationOwners(
	organizationId: string,
	now: Date = new Date(),
): Promise<NoticeRecipient[]> {
	const rows = await db
		.select({
			userId: UserOrganization.userId,
			email: User.email,
			bannedAt: User.bannedAt,
			banExpiresAt: User.banExpiresAt,
		})
		.from(UserOrganization)
		.innerJoin(User, eq(User.id, UserOrganization.userId))
		.innerJoin(
			OrganizationRole,
			eq(OrganizationRole.id, UserOrganization.organizationRoleId),
		)
		.where(
			and(
				eq(UserOrganization.organizationId, organizationId),
				eq(UserOrganization.active, true),
				eq(OrganizationRole.name, 'admin'),
				isNull(OrganizationRole.organizationId),
			),
		)
	const seen = new Set<string>()
	const owners: NoticeRecipient[] = []
	for (const row of rows.sort((a, b) => a.userId.localeCompare(b.userId))) {
		if (seen.has(row.userId) || !row.email) continue
		if (
			row.bannedAt !== null &&
			(row.banExpiresAt === null || row.banExpiresAt > now)
		) {
			continue
		}
		seen.add(row.userId)
		owners.push({ userId: row.userId, email: row.email })
		if (owners.length >= MAX_OWNERS) break
	}
	return owners
}

/** An active member's address, or null when they left or are not a member. */
export async function resolveActiveMember(
	organizationId: string,
	userId: string,
): Promise<NoticeRecipient | null> {
	const [row] = await db
		.select({ userId: UserOrganization.userId, email: User.email })
		.from(UserOrganization)
		.innerJoin(User, eq(User.id, UserOrganization.userId))
		.where(
			and(
				eq(UserOrganization.organizationId, organizationId),
				eq(UserOrganization.userId, userId),
				eq(UserOrganization.active, true),
			),
		)
		.limit(1)
	return row?.email ? { userId: row.userId, email: row.email } : null
}

/**
 * One in-app notification and one email per recipient (#323, #322, #128). The
 * notification row is also the claim: a repeat with the same `entityId` tells
 * nobody twice. An email failure never throws. Neither carries a guest, a card
 * or an amount: a title, a place, a date or a count.
 */
export async function sendPlanNotice(
	input: {
		organizationId: string
		kind: PlanNoticeKind
		/** Makes the notice once-only per recipient. */
		entityId: string
		recipients: readonly NoticeRecipient[]
		params: PlanNoticeParams
		locationId?: string | null
		/** Skip the email (the notification is still written). */
		inAppOnly?: boolean
	},
	deps: NoticeDeps = defaultDeps,
): Promise<{ inApp: number; emailed: number }> {
	const [org] = await db
		.select({ slug: Organization.slug })
		.from(Organization)
		.where(eq(Organization.id, input.organizationId))
		.limit(1)
	if (!org || input.recipients.length === 0) return { inApp: 0, emailed: 0 }
	const locale = planNoticeLocale(await orgDefaultLocale(input.organizationId))
	const copy = planNoticeCopy(input.kind, input.params, locale)
	const base = String(ENV.BASE_URL ?? '').replace(/\/$/, '')
	const url = `${base}/${org.slug}${planNoticePath(input.kind, input.locationId)}`
	let inApp = 0
	let emailed = 0
	for (const recipient of input.recipients) {
		const claimed = await db
			.insert(Notification)
			.values({
				userId: recipient.userId,
				organizationId: input.organizationId,
				type: PLAN_NOTICE_NOTIFICATION_TYPE[input.kind],
				entityId: input.entityId,
				payload: JSON.stringify({
					orgSlug: org.slug,
					...(input.params.title ? { title: input.params.title } : {}),
					...(input.params.notice ? { notice: input.params.notice } : {}),
					...(input.params.locationName
						? { locationName: input.params.locationName }
						: {}),
					...(input.locationId ? { locationId: input.locationId } : {}),
					...(input.params.date ? { date: input.params.date } : {}),
					...(input.params.quantity !== undefined
						? { quantity: input.params.quantity }
						: {}),
					...(input.params.previousQuantity !== undefined &&
					input.params.previousQuantity !== null
						? { previousQuantity: input.params.previousQuantity }
						: {}),
				}),
			})
			.onConflictDoNothing()
			.returning({ id: Notification.id })
		if (claimed.length === 0) continue
		inApp += 1
		if (input.inAppOnly) continue
		try {
			const result = await deps.sendEmail({
				to: recipient.email,
				subject: copy.subject,
				react: createElement(StaffingAlertEmail, {
					eyebrow: copy.eyebrow,
					headline: copy.headline,
					detail: copy.detail,
					actionLabel: copy.actionLabel,
					actionUrl: url,
					settingsNote: '',
				}),
			})
			if (result.status !== 'error') emailed += 1
		} catch {
			console.error('Failed to send a plan notice email', {
				kind: input.kind,
			})
		}
	}
	return { inApp, emailed }
}
