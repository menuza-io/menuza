import { db, eq, ReportSchedule, ReportScheduleRecipient } from '@repo/database'
import { describe, expect, it } from 'vitest'
import { reportUnsubscribeUrl } from '#app/utils/reports/report-unsubscribe.server.ts'
import { setupTestOrgWithUser } from '#tests/test-utils.ts'
import { action, loader } from './report-unsubscribe.ts'

async function seedSchedule() {
	const { user, organization } = await setupTestOrgWithUser('admin')
	const [schedule] = await db
		.insert(ReportSchedule)
		.values({
			organizationId: organization.id,
			cadence: 'daily',
			hour: 8,
			timeZone: 'UTC',
			createdById: user.id,
		})
		.returning()
	await db
		.insert(ReportScheduleRecipient)
		.values({ scheduleId: schedule!.id, userId: user.id })
	return { user, schedule: schedule! }
}

const tokenOf = (url: string) => new URL(url).searchParams.get('token')!

function call(
	fn: typeof loader | typeof action,
	token: string,
	method = 'GET',
) {
	const url = new URL(
		`http://localhost:3001/resources/report-unsubscribe?token=${encodeURIComponent(token)}`,
	)
	return fn({
		request: new Request(url, { method }),
		params: {},
		context: undefined,
	} as never) as Promise<Response>
}

async function recipient(scheduleId: string, userId: string) {
	const [row] = await db
		.select()
		.from(ReportScheduleRecipient)
		.where(eq(ReportScheduleRecipient.scheduleId, scheduleId))
	expect(row!.userId).toBe(userId)
	return row!
}

describe('report-unsubscribe', () => {
	it('GET shows a confirmation and changes nothing', async () => {
		const { user, schedule } = await seedSchedule()
		const token = tokenOf(
			reportUnsubscribeUrl({
				kind: 'schedule',
				scheduleId: schedule.id,
				userId: user.id,
			}),
		)
		const response = await call(loader, token)
		expect(response.status).toBe(200)
		expect(await response.text()).toContain('<form method="post"')
		expect((await recipient(schedule.id, user.id)).unsubscribedAt).toBeNull()
	})

	it('POST unsubscribes the recipient, and again is harmless', async () => {
		const { user, schedule } = await seedSchedule()
		const token = tokenOf(
			reportUnsubscribeUrl({
				kind: 'schedule',
				scheduleId: schedule.id,
				userId: user.id,
			}),
		)
		const response = await call(action, token, 'POST')
		expect(response.status).toBe(200)
		expect(response.headers.get('Cache-Control')).toContain('no-store')
		expect(
			(await recipient(schedule.id, user.id)).unsubscribedAt,
		).not.toBeNull()
		expect((await call(action, token, 'POST')).status).toBe(200)
	})

	it('answers 400 for a forged, edited or foreign-kind token and changes nothing', async () => {
		const { user, schedule } = await seedSchedule()
		const good = tokenOf(
			reportUnsubscribeUrl({
				kind: 'schedule',
				scheduleId: schedule.id,
				userId: user.id,
			}),
		)
		const [payload, mac] = good.split('.')
		const edited = `${Buffer.from(
			JSON.stringify({
				kind: 'schedule',
				scheduleId: schedule.id,
				userId: 'x',
			}),
		).toString('base64url')}.${mac}`
		const monthly = tokenOf(
			reportUnsubscribeUrl({
				kind: 'monthly',
				organizationId: 'org',
				userId: user.id,
			}),
		)
		for (const token of ['garbage', `${payload}.`, edited, monthly]) {
			expect((await call(loader, token)).status).toBe(400)
			expect((await call(action, token, 'POST')).status).toBe(400)
		}
		expect((await recipient(schedule.id, user.id)).unsubscribedAt).toBeNull()
	})

	it('refuses other methods on the action', async () => {
		expect((await call(action, 'x', 'GET')).status).toBe(405)
	})
})
