import {
	and,
	asc,
	db,
	eq,
	inArray,
	lt,
	NotificationPreference,
	OperatorPushDelivery,
	OperatorPushDevice,
} from '@repo/database'
import {
	getOperatorPushProvider,
	type OperatorPushMessage,
} from './push-provider.server.ts'

/**
 * The one hook that mirrors an in-app `Notification` to the member's phones.
 * Call it right after the row is written. It adds no alert logic of its own:
 * the caller decided the member gets the notification, this only checks the
 * member's push switch for that workflow and sends.
 *
 * A push payload passes through Apple, Google and Expo, so the copy here is
 * fixed text per kind and the data is `{ kind, url, notificationId }`: never a
 * name, comment, form name or answer.
 */

type PushCopy = { title: string; body: string }

const PUSH_KINDS = {
	mention: {
		workflow: 'comment-mention-workflow',
		copy: {
			en: {
				title: 'You were mentioned',
				body: 'Someone mentioned you in a comment.',
			},
			ar: {
				title: 'تمت الإشارة إليك',
				body: 'أشار إليك أحدهم في تعليق.',
			},
		},
	},
	comment: {
		workflow: 'note-comment-workflow',
		copy: {
			en: { title: 'New comment', body: 'Someone commented on your note.' },
			ar: { title: 'تعليق جديد', body: 'علّق أحدهم على ملاحظتك.' },
		},
	},
	'form-response': {
		workflow: 'form-response-workflow',
		copy: {
			en: {
				title: 'New form response',
				body: 'A website form got a new response.',
			},
			ar: {
				title: 'رد جديد على نموذج',
				body: 'تلقى أحد نماذج موقعك رداً جديداً.',
			},
		},
	},
	'sso-failure': {
		workflow: 'sso-failure-workflow',
		copy: {
			en: {
				title: 'Sign-in failures',
				body: 'Single sign-on is failing repeatedly.',
			},
			ar: {
				title: 'فشل تسجيل الدخول',
				body: 'يفشل تسجيل الدخول الموحد بشكل متكرر.',
			},
		},
	},
	'staffing-attendance': {
		workflow: 'staffing-attendance-workflow',
		copy: {
			en: {
				title: 'Time clock alert',
				body: 'A time clock event needs your attention.',
			},
			ar: {
				title: 'تنبيه ساعة الدوام',
				body: 'هناك حدث في ساعة الدوام يحتاج إلى انتباهك.',
			},
		},
	},
	'staffing-overtime': {
		workflow: 'staffing-overtime-workflow',
		copy: {
			en: {
				title: 'Overtime alert',
				body: 'Someone is close to overtime or has reached it.',
			},
			ar: {
				title: 'تنبيه العمل الإضافي',
				body: 'اقترب أحدهم من العمل الإضافي أو بلغه.',
			},
		},
	},
	'staffing-schedule': {
		workflow: 'staffing-schedule-workflow',
		copy: {
			en: {
				title: 'Schedule published',
				body: 'A new schedule is ready to view.',
			},
			ar: {
				title: 'تم نشر الجدول',
				body: 'جدول جديد جاهز للعرض.',
			},
		},
	},
	'staffing-hiring': {
		workflow: 'staffing-hiring-workflow',
		copy: {
			en: {
				title: 'Hiring update',
				body: 'A hiring item needs your attention.',
			},
			ar: {
				title: 'تحديث التوظيف',
				body: 'هناك عنصر توظيف يحتاج إلى انتباهك.',
			},
		},
	},
} satisfies Record<
	string,
	{ workflow: string; copy: Record<'en' | 'ar', PushCopy> }
>

export type PushNotificationKind = keyof typeof PUSH_KINDS

/** The workflow whose preference row holds the push switch for a kind. */
export function pushWorkflowForKind(kind: PushNotificationKind) {
	return PUSH_KINDS[kind].workflow
}

export function isPushNotificationKind(
	value: string,
): value is PushNotificationKind {
	return Object.hasOwn(PUSH_KINDS, value)
}

export type PushNotificationInput = {
	userId: string
	organizationId: string
	kind: PushNotificationKind
	/** The `Notification` row id. */
	notificationId: string
	/** An in-app path such as `/acme/website/forms/abc`. Never a full URL. */
	url: string | null
}

/**
 * Sends the push for one written notification. Never throws: a push failure
 * must not undo or fail the in-app delivery.
 */
export async function pushNotification(
	input: PushNotificationInput,
): Promise<{ sent: number }> {
	try {
		const kind = PUSH_KINDS[input.kind]
		const [preference] = await db
			.select({ push: NotificationPreference.push })
			.from(NotificationPreference)
			.where(
				and(
					eq(NotificationPreference.userId, input.userId),
					eq(NotificationPreference.organizationId, input.organizationId),
					eq(NotificationPreference.workflow, kind.workflow),
				),
			)
			.limit(1)
		if (preference && !preference.push) return { sent: 0 }

		const devices = await db
			.select({
				id: OperatorPushDevice.id,
				token: OperatorPushDevice.token,
				locale: OperatorPushDevice.locale,
			})
			.from(OperatorPushDevice)
			.where(eq(OperatorPushDevice.userId, input.userId))
		if (devices.length === 0) return { sent: 0 }

		const url = input.url && /^\/(?![/\\])/.test(input.url) ? input.url : null
		const messages: OperatorPushMessage[] = devices.map((device) => {
			const copy = kind.copy[device.locale === 'ar' ? 'ar' : 'en']
			return {
				token: device.token,
				title: copy.title,
				body: copy.body,
				data: {
					kind: input.kind,
					url,
					notificationId: input.notificationId,
				},
				messageId: device.id,
			}
		})

		const tickets = await getOperatorPushProvider().send(messages)
		const stale: string[] = []
		const accepted: Array<{ deviceId: string; ticketId: string }> = []
		for (const ticket of tickets) {
			if (ticket.status === 'ok') {
				accepted.push({
					deviceId: ticket.messageId,
					ticketId: ticket.ticketId,
				})
			} else if (ticket.status === 'invalid_token') {
				stale.push(ticket.messageId)
			}
		}
		if (stale.length > 0) {
			await db
				.delete(OperatorPushDevice)
				.where(inArray(OperatorPushDevice.id, stale))
		}
		if (accepted.length > 0) {
			await db
				.insert(OperatorPushDelivery)
				.values(accepted)
				.onConflictDoNothing()
		}
		return { sent: accepted.length }
	} catch (error) {
		console.error(
			'Operator push failed:',
			error instanceof Error ? error.name : 'unknown',
		)
		return { sent: 0 }
	}
}

/** Expo keeps receipts for 24 hours. */
const RECEIPT_MAX_AGE_MS = 24 * 60 * 60_000
/** Receipts are ready about 15 minutes after the send; ask after 10. */
const RECEIPT_MIN_AGE_MS = 10 * 60_000
const RECEIPT_BATCH = 1000

/**
 * Reads Expo receipts for tickets old enough to have one, deletes devices
 * whose receipt says DeviceNotRegistered, and forgets tickets that were read
 * or are past Expo's retention.
 */
export async function readPushReceipts(now = new Date()) {
	const due = await db
		.select({
			id: OperatorPushDelivery.id,
			ticketId: OperatorPushDelivery.ticketId,
			deviceId: OperatorPushDelivery.deviceId,
		})
		.from(OperatorPushDelivery)
		.where(
			lt(
				OperatorPushDelivery.createdAt,
				new Date(now.getTime() - RECEIPT_MIN_AGE_MS),
			),
		)
		.orderBy(asc(OperatorPushDelivery.createdAt))
		.limit(RECEIPT_BATCH)
	// Forget tickets past Expo's retention only after reading the oldest ones
	// first, so a backlog cannot age out unread stale-token receipts.
	const ageOut = () =>
		db
			.delete(OperatorPushDelivery)
			.where(
				lt(
					OperatorPushDelivery.createdAt,
					new Date(now.getTime() - RECEIPT_MAX_AGE_MS),
				),
			)
	if (due.length === 0) {
		await ageOut()
		return { checked: 0, devicesRemoved: 0 }
	}

	const receipts = await getOperatorPushProvider().receipts(
		due.map((row) => row.ticketId),
	)
	const byTicket = new Map(due.map((row) => [row.ticketId, row]))
	const staleDevices = new Set<string>()
	const read: string[] = []
	for (const receipt of receipts) {
		const row = byTicket.get(receipt.ticketId)
		if (!row) continue
		read.push(row.id)
		if (receipt.status === 'invalid_token') staleDevices.add(row.deviceId)
	}
	if (staleDevices.size > 0) {
		// Deliveries of a removed device go with it (cascade).
		await db
			.delete(OperatorPushDevice)
			.where(inArray(OperatorPushDevice.id, [...staleDevices]))
	}
	if (read.length > 0) {
		await db
			.delete(OperatorPushDelivery)
			.where(inArray(OperatorPushDelivery.id, read))
	}
	await ageOut()
	return { checked: read.length, devicesRemoved: staleDevices.size }
}
