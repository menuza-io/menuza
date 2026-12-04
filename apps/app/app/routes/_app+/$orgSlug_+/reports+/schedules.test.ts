import { db, eq, ReportSchedule } from '@repo/database'
import { describe, expect, it } from 'vitest'
import {
	addOrganizationMember,
	createAuthenticatedRequest,
	createTestSession,
	createTestUser,
	setupTestOrgWithUser,
} from '#tests/test-utils.ts'
import { action as preferencesAction } from './email-preferences.ts'
import { action, loader } from './schedules.tsx'

async function call(
	// Both the schedules and the email-preferences actions go through here.
	fn: (args: never) => unknown,
	orgSlug: string,
	cookie: string,
	body: unknown,
) {
	const request = createAuthenticatedRequest(
		`http://localhost:3000/${orgSlug}/reports/schedules`,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		},
		cookie,
	)
	try {
		const result = (await fn({
			request,
			params: { orgSlug },
			context: {},
		} as never)) as { data: any; init?: { status?: number } | null }
		return { status: result.init?.status ?? 200, data: result.data }
	} catch (error) {
		if (error instanceof Response) return { status: error.status, data: null }
		throw error
	}
}

async function load(orgSlug: string, cookie: string) {
	const request = createAuthenticatedRequest(
		`http://localhost:3000/${orgSlug}/reports/schedules`,
		{},
		cookie,
	)
	try {
		const result = (await loader({
			request,
			params: { orgSlug },
			context: {},
		} as never)) as { data: any }
		return { status: 200, data: result.data }
	} catch (error) {
		if (error instanceof Response) return { status: error.status, data: null }
		throw error
	}
}

const timing = {
	cadence: 'daily',
	weekday: null,
	hour: 8,
	timeZone: 'UTC',
	locale: 'en',
}

describe('reports schedules route', () => {
	it('creates, lists, pauses, resumes and deletes a schedule', async () => {
		const { user, organization, cookie } = await setupTestOrgWithUser('admin')
		const created = await call(action, organization.slug, cookie, {
			intent: 'create',
			savedReportId: null,
			recipientUserIds: [user.id],
			...timing,
		})
		expect(created.status).toBe(200)
		const loaded = await load(organization.slug, cookie)
		expect(loaded.data.schedules).toHaveLength(1)
		expect(loaded.data.schedules[0]).toMatchObject({
			builtIn: 'daily_summary',
			canManage: true,
		})
		expect(loaded.data.members.map((m: { id: string }) => m.id)).toContain(
			user.id,
		)
		const id = loaded.data.schedules[0].id
		expect(
			(await call(action, organization.slug, cookie, { intent: 'pause', id }))
				.status,
		).toBe(200)
		const [paused] = await db
			.select()
			.from(ReportSchedule)
			.where(eq(ReportSchedule.id, id))
		expect(paused?.pausedAt).not.toBeNull()
		await call(action, organization.slug, cookie, { intent: 'resume', id })
		const [resumed] = await db
			.select()
			.from(ReportSchedule)
			.where(eq(ReportSchedule.id, id))
		expect(resumed?.pausedAt).toBeNull()
		expect(
			(await call(action, organization.slug, cookie, { intent: 'delete', id }))
				.status,
		).toBe(200)
		expect((await load(organization.slug, cookie)).data.schedules).toHaveLength(
			0,
		)
	})

	it('answers 422 with a code for an invalid schedule and 400 for a bad body', async () => {
		const { organization, cookie } = await setupTestOrgWithUser('admin')
		const noRecipients = await call(action, organization.slug, cookie, {
			intent: 'create',
			savedReportId: null,
			recipientUserIds: [],
			...timing,
		})
		expect(noRecipients.status).toBe(422)
		expect(noRecipients.data.error).toBe('no_recipients')
		const bad = await call(action, organization.slug, cookie, {
			intent: 'nope',
		})
		expect(bad.status).toBe(400)
	})

	it('answers 404 for a schedule of another organization', async () => {
		const first = await setupTestOrgWithUser('admin')
		const second = await setupTestOrgWithUser('admin')
		await call(action, first.organization.slug, first.cookie, {
			intent: 'create',
			savedReportId: null,
			recipientUserIds: [first.user.id],
			...timing,
		})
		const [row] = await db
			.select()
			.from(ReportSchedule)
			.where(eq(ReportSchedule.organizationId, first.organization.id))
		const result = await call(action, second.organization.slug, second.cookie, {
			intent: 'delete',
			id: row!.id,
		})
		expect(result.status).toBe(404)
		expect(result.data.error).toBe('not_found')
	})

	it('refuses a signed-out caller and a member of another organization', async () => {
		const { organization } = await setupTestOrgWithUser('admin')
		const outsider = await createTestUser()
		const { cookie } = await createTestSession(outsider.id)
		expect((await load(organization.slug, cookie)).status).toBeGreaterThan(399)
		expect(
			(
				await call(action, organization.slug, cookie, {
					intent: 'pause',
					id: 'x',
				})
			).status,
		).toBeGreaterThan(399)
		const anonymous = new Request(
			`http://localhost:3000/${organization.slug}/reports/schedules`,
		)
		await expect(
			loader({
				request: anonymous,
				params: { orgSlug: organization.slug },
				context: {},
			} as never),
		).rejects.toBeDefined()
	})
})

describe('report email preferences route', () => {
	it('lets a recipient opt out and back in, and only for their own row', async () => {
		const { user, organization, cookie } = await setupTestOrgWithUser('admin')
		await call(action, organization.slug, cookie, {
			intent: 'create',
			savedReportId: null,
			recipientUserIds: [user.id],
			...timing,
		})
		const [row] = await db
			.select()
			.from(ReportSchedule)
			.where(eq(ReportSchedule.organizationId, organization.id))
		const off = await call(preferencesAction, organization.slug, cookie, {
			scheduleId: row!.id,
			subscribed: false,
		})
		expect(off.status).toBe(200)
		const loaded = await load(organization.slug, cookie)
		expect(loaded.data.schedules[0].recipients[0].unsubscribed).toBe(true)
		await call(preferencesAction, organization.slug, cookie, {
			scheduleId: row!.id,
			subscribed: true,
		})
		expect(
			(await load(organization.slug, cookie)).data.schedules[0].recipients[0]
				.unsubscribed,
		).toBe(false)

		// Another member who is not a recipient cannot change anyone's row.
		const other = await createTestUser()
		await addOrganizationMember(other.id, organization.id)
		const { cookie: otherCookie } = await createTestSession(other.id)
		const forbidden = await call(
			preferencesAction,
			organization.slug,
			otherCookie,
			{ scheduleId: row!.id, subscribed: false },
		)
		expect(forbidden.status).toBe(404)
		const bad = await call(preferencesAction, organization.slug, cookie, {
			scheduleId: row!.id,
		})
		expect(bad.status).toBe(400)
	})
})
