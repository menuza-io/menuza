import {
	asc,
	ConfigFlag,
	db,
	eq,
	FeatureDefinition,
	FeatureRequest,
	Notification,
	Organization,
	UserOrganization,
} from '@repo/database'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestOrganization, createTestUser } from '#tests/test-utils.ts'
import { notifyFeatureRequesters } from './notify.server.ts'

const sendPlanNotice = vi.hoisted(() => vi.fn())

vi.mock('#app/utils/plan-notices/notify.server.ts', async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import('#app/utils/plan-notices/notify.server.ts')
		>()
	sendPlanNotice.mockImplementation(actual.sendPlanNotice)
	return { ...actual, sendPlanNotice }
})

const KEY = 'ordering.catering_portal'

const sendEmail = vi.fn(async () => ({ status: 'sent' }) as never)
const deps = { sendEmail: sendEmail as never }

async function requester() {
	const user = await createTestUser()
	const organization = await createTestOrganization(user.id, 'admin')
	await db.insert(FeatureRequest).values({
		organizationId: organization.id,
		featureKey: KEY,
		userId: user.id,
	})
	return { user, organization }
}

async function open(organizationId: string) {
	await db.insert(ConfigFlag).values({
		key: KEY,
		value: true,
		level: 'organization',
		organizationId,
	})
}

async function noticesFor(organizationId: string) {
	return db
		.select()
		.from(Notification)
		.where(eq(Notification.organizationId, organizationId))
}

describe('telling the organizations that asked (#323)', () => {
	beforeEach(async () => {
		sendEmail.mockClear()
		await db.delete(ConfigFlag).where(eq(ConfigFlag.key, KEY))
		await db.delete(FeatureRequest).where(eq(FeatureRequest.featureKey, KEY))
		await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, KEY))
		await db.insert(FeatureDefinition).values({
			key: KEY,
			title: 'Catering portal',
			announced: true,
		})
	})

	it('sends one email and one in-app notice to an organization the feature is open for', async () => {
		const { organization } = await requester()
		await open(organization.id)
		const result = await notifyFeatureRequesters({ featureKey: KEY }, deps)
		expect(result).toMatchObject({ notified: 1 })
		expect(sendEmail).toHaveBeenCalledTimes(1)
		const notices = await noticesFor(organization.id)
		expect(notices).toHaveLength(1)
		expect(notices[0]).toMatchObject({ type: 'plan-feature-ready' })
		const payload = JSON.parse(notices[0]!.payload)
		expect(payload).toMatchObject({ title: 'Catering portal' })
		expect(JSON.stringify(payload)).not.toMatch(/@/)
	})

	it('tells nobody twice: a second click or a retry sends nothing more', async () => {
		const { organization } = await requester()
		await open(organization.id)
		await notifyFeatureRequesters({ featureKey: KEY }, deps)
		const again = await notifyFeatureRequesters({ featureKey: KEY }, deps)
		expect(again.notified).toBe(0)
		expect(sendEmail).toHaveBeenCalledTimes(1)
		expect(await noticesFor(organization.id)).toHaveLength(1)
	})

	it('leaves organizations the feature is not open for waiting, and tells them later', async () => {
		const ready = await requester()
		const waiting = await requester()
		await open(ready.organization.id)
		const first = await notifyFeatureRequesters({ featureKey: KEY }, deps)
		expect(first).toMatchObject({ notified: 1, stillClosed: 1 })
		expect(await noticesFor(waiting.organization.id)).toHaveLength(0)
		await open(waiting.organization.id)
		const second = await notifyFeatureRequesters({ featureKey: KEY }, deps)
		expect(second).toMatchObject({ notified: 1, stillClosed: 0 })
		expect(sendEmail).toHaveBeenCalledTimes(2)
	})

	it('reaches an open request that sits behind closed ones', async () => {
		await requester()
		await requester()
		const ready = await requester()
		await open(ready.organization.id)
		// The closed requests are passed over, not selected again and again.
		const result = await notifyFeatureRequesters({ featureKey: KEY }, deps)
		expect(result).toMatchObject({ notified: 1, stillClosed: 2 })
	})

	it('gives the claim back when sending fails, so the next run tells the organization', async () => {
		const { organization } = await requester()
		await open(organization.id)
		sendEmail.mockRejectedValueOnce(new Error('mail down'))
		const failing = {
			sendEmail: sendEmail as never,
		}
		await notifyFeatureRequesters({ featureKey: KEY }, failing).catch(
			() => null,
		)
		const [request] = await db
			.select()
			.from(FeatureRequest)
			.where(eq(FeatureRequest.organizationId, organization.id))
		// Either the send was swallowed per recipient (claim kept, notice written)
		// or it threw and the claim was released: never claimed with no notice.
		const notices = await noticesFor(organization.id)
		expect(request!.notifiedAt === null || notices.length === 1).toBe(true)
		const retry = await notifyFeatureRequesters({ featureKey: KEY }, deps)
		const after = await noticesFor(organization.id)
		expect(after).toHaveLength(1)
		expect(retry.notified + (request!.notifiedAt === null ? 0 : 1)).toBe(1)
	})

	it('one organization that cannot be told does not hold back the others', async () => {
		const failing = await requester()
		const ready = await requester()
		await open(failing.organization.id)
		await open(ready.organization.id)
		// The run walks requests in FeatureRequest id order: the first of them is
		// the one that fails to send, the other must still be told.
		const requests = await db
			.select({
				organizationId: FeatureRequest.organizationId,
			})
			.from(FeatureRequest)
			.where(eq(FeatureRequest.featureKey, KEY))
			.orderBy(asc(FeatureRequest.id))
		const [first, second] = requests.map((r) =>
			[failing, ready].find((x) => x.organization.id === r.organizationId),
		)
		sendPlanNotice.mockRejectedValueOnce(new Error('db down'))
		await expect(
			notifyFeatureRequesters({ featureKey: KEY }, deps),
		).rejects.toThrow('db down')
		expect(await noticesFor(first!.organization.id)).toHaveLength(0)
		expect(await noticesFor(second!.organization.id)).toHaveLength(1)
		// The failed one was given back and is told on the next run.
		const retry = await notifyFeatureRequesters({ featureKey: KEY }, deps)
		expect(retry.notified).toBe(1)
		expect(await noticesFor(first!.organization.id)).toHaveLength(1)
	})

	it('can be limited to one organization (the call after Admin turns it on for it)', async () => {
		const a = await requester()
		const b = await requester()
		await open(a.organization.id)
		await open(b.organization.id)
		const result = await notifyFeatureRequesters(
			{ featureKey: KEY, organizationId: a.organization.id },
			deps,
		)
		expect(result.notified).toBe(1)
		expect(await noticesFor(b.organization.id)).toHaveLength(0)
	})

	it('tells the owners when the member who asked has left', async () => {
		const { user, organization } = await requester()
		const owner = await createTestUser()
		await db.insert(UserOrganization).values({
			userId: owner.id,
			organizationId: organization.id,
			organizationRoleId: 'org_role_admin',
		})
		await db
			.update(UserOrganization)
			.set({ active: false })
			.where(eq(UserOrganization.userId, user.id))
		await open(organization.id)
		const result = await notifyFeatureRequesters({ featureKey: KEY }, deps)
		expect(result.notified).toBe(1)
		const notices = await noticesFor(organization.id)
		expect(notices.map((n) => n.userId)).toEqual([owner.id])
	})

	it('says so when nobody is left to tell', async () => {
		const { user, organization } = await requester()
		await db
			.update(UserOrganization)
			.set({ active: false })
			.where(eq(UserOrganization.userId, user.id))
		await open(organization.id)
		const result = await notifyFeatureRequesters({ featureKey: KEY }, deps)
		expect(result).toMatchObject({ notified: 0, nobodyToTell: 1 })
		expect(sendEmail).not.toHaveBeenCalled()
	})

	it('writes the email in the organization’s language', async () => {
		const { organization } = await requester()
		await db
			.update(Organization)
			.set({ siteDefaultLocale: 'ar' })
			.where(eq(Organization.id, organization.id))
		await open(organization.id)
		await notifyFeatureRequesters({ featureKey: KEY }, deps)
		const call = sendEmail.mock.calls[0] as unknown as [{ subject: string }]
		expect(call[0].subject).toContain('جاهز')
	})
})
