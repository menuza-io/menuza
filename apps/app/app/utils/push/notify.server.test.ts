import {
	db,
	eq,
	Notification,
	NotificationPreference,
	OperatorPushDelivery,
	OperatorPushDevice,
} from '@repo/database'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestOrganization, createTestUser } from '#tests/test-utils.ts'
import { registerOperatorDevice } from './devices.server.ts'
import {
	pushNotification,
	pushWorkflowForKind,
	readPushReceipts,
} from './notify.server.ts'
import {
	MockOperatorPushProvider,
	setOperatorPushProvider,
} from './push-provider.server.ts'

let counter = 0
const token = () => `ExponentPushToken[notify-${Date.now()}-${counter++}]`

let mock: MockOperatorPushProvider

beforeEach(() => {
	mock = new MockOperatorPushProvider()
	setOperatorPushProvider(mock)
})
afterEach(() => setOperatorPushProvider(null))

async function setup(locale = 'en') {
	const user = await createTestUser()
	const organization = await createTestOrganization(user.id, 'admin')
	const t = token()
	await registerOperatorDevice(user.id, {
		token: t,
		platform: 'ios',
		locale: locale as 'en',
	})
	const [notification] = await db
		.insert(Notification)
		.values({
			userId: user.id,
			organizationId: organization.id,
			type: 'form-response',
			entityId: `e-${counter++}`,
			payload: '{}',
		})
		.returning({ id: Notification.id })
	return { user, organization, token: t, notificationId: notification!.id }
}

describe('pushNotification', () => {
	it('sends fixed copy with only kind, url and notification id as data', async () => {
		const { user, organization, token: t, notificationId } = await setup()
		const result = await pushNotification({
			userId: user.id,
			organizationId: organization.id,
			kind: 'form-response',
			notificationId,
			url: '/acme/website/forms/f1',
		})
		expect(result.sent).toBe(1)
		expect(mock.sent).toHaveLength(1)
		const message = mock.sent[0]!
		expect(message.token).toBe(t)
		expect(message.title).toBe('New form response')
		expect(Object.keys(message.data).sort()).toEqual([
			'kind',
			'notificationId',
			'url',
		])
		expect(message.data.url).toBe('/acme/website/forms/f1')
		const deliveries = await db.select().from(OperatorPushDelivery)
		expect(deliveries.some((row) => row.ticketId.startsWith('mock-'))).toBe(
			true,
		)
	})

	it('localizes to the device locale', async () => {
		const { user, organization, notificationId } = await setup('ar')
		await pushNotification({
			userId: user.id,
			organizationId: organization.id,
			kind: 'sso-failure',
			notificationId,
			url: null,
		})
		expect(mock.sent[0]!.title).toBe('فشل تسجيل الدخول')
		expect(mock.sent[0]!.data.url).toBeNull()
	})

	it('refuses a url that is not an in-app path', async () => {
		const { user, organization, notificationId } = await setup()
		await pushNotification({
			userId: user.id,
			organizationId: organization.id,
			kind: 'mention',
			notificationId,
			url: 'https://evil.example/phish',
		})
		expect(mock.sent[0]!.data.url).toBeNull()
	})

	it('sends nothing when the member turned push off for that workflow', async () => {
		const { user, organization, notificationId } = await setup()
		await db.insert(NotificationPreference).values({
			userId: user.id,
			organizationId: organization.id,
			workflow: pushWorkflowForKind('form-response'),
			push: false,
		})
		const result = await pushNotification({
			userId: user.id,
			organizationId: organization.id,
			kind: 'form-response',
			notificationId,
			url: null,
		})
		expect(result.sent).toBe(0)
		expect(mock.sent).toHaveLength(0)
	})

	it('push is per workflow: another workflow still sends', async () => {
		const { user, organization, notificationId } = await setup()
		await db.insert(NotificationPreference).values({
			userId: user.id,
			organizationId: organization.id,
			workflow: pushWorkflowForKind('form-response'),
			push: false,
		})
		const result = await pushNotification({
			userId: user.id,
			organizationId: organization.id,
			kind: 'sso-failure',
			notificationId,
			url: null,
		})
		expect(result.sent).toBe(1)
	})

	it('does nothing for a member with no phone', async () => {
		const user = await createTestUser()
		const organization = await createTestOrganization(user.id, 'admin')
		const result = await pushNotification({
			userId: user.id,
			organizationId: organization.id,
			kind: 'mention',
			notificationId: 'n1',
			url: null,
		})
		expect(result.sent).toBe(0)
		expect(mock.sent).toHaveLength(0)
	})

	it('deletes a device the ticket reports as invalid', async () => {
		const { user, organization, token: t, notificationId } = await setup()
		mock.invalidTokens.add(t)
		await pushNotification({
			userId: user.id,
			organizationId: organization.id,
			kind: 'mention',
			notificationId,
			url: null,
		})
		const left = await db
			.select()
			.from(OperatorPushDevice)
			.where(eq(OperatorPushDevice.userId, user.id))
		expect(left).toHaveLength(0)
	})

	it('never throws when the provider fails', async () => {
		const { user, organization, notificationId } = await setup()
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
		setOperatorPushProvider({
			name: 'broken',
			send: () => Promise.reject(new Error('boom')),
			receipts: () => Promise.resolve([]),
		})
		await expect(
			pushNotification({
				userId: user.id,
				organizationId: organization.id,
				kind: 'mention',
				notificationId,
				url: null,
			}),
		).resolves.toEqual({ sent: 0 })
		spy.mockRestore()
	})
})

describe('readPushReceipts', () => {
	it('removes a device whose receipt says DeviceNotRegistered', async () => {
		const { user, organization, token: t, notificationId } = await setup()
		await pushNotification({
			userId: user.id,
			organizationId: organization.id,
			kind: 'mention',
			notificationId,
			url: null,
		})
		mock.staleTokens.add(t)
		// Too fresh: nothing is asked yet.
		expect(await readPushReceipts(new Date())).toMatchObject({
			devicesRemoved: 0,
		})
		const later = new Date(Date.now() + 20 * 60_000)
		const result = await readPushReceipts(later)
		expect(result.devicesRemoved).toBeGreaterThanOrEqual(1)
		const left = await db
			.select()
			.from(OperatorPushDevice)
			.where(eq(OperatorPushDevice.userId, user.id))
		expect(left).toHaveLength(0)
	})

	it('keeps a healthy device and forgets the read ticket', async () => {
		const { user, organization, notificationId } = await setup()
		await pushNotification({
			userId: user.id,
			organizationId: organization.id,
			kind: 'mention',
			notificationId,
			url: null,
		})
		await readPushReceipts(new Date(Date.now() + 20 * 60_000))
		const devices = await db
			.select()
			.from(OperatorPushDevice)
			.where(eq(OperatorPushDevice.userId, user.id))
		expect(devices).toHaveLength(1)
	})
})
