import { db, eq, FeatureDefinition, Notification } from '@repo/database'
import { describe, expect, it, vi } from 'vitest'
import { createTestOrganization, createTestUser } from '#tests/test-utils.ts'
import { notifyLabsWithdrawn } from './withdraw.server.ts'

const KEY = 'ordering.withdrawn_preview'
const sendEmail = vi.fn(async () => ({ status: 'sent' }) as never)

describe('telling owners a preview was withdrawn (#322)', () => {
	async function setup(withdrawn: boolean, notice: string | null) {
		await db.delete(FeatureDefinition).where(eq(FeatureDefinition.key, KEY))
		await db.insert(FeatureDefinition).values({
			key: KEY,
			title: 'Quick reorder',
			labs: true,
			labsWithdrawnAt: withdrawn ? new Date() : null,
			labsWithdrawnNotice: notice,
		})
		const owner = await createTestUser()
		const organization = await createTestOrganization(owner.id, 'admin')
		return { owner, organization }
	}

	it('sends one email and one notice to each owner, with the note Menuza wrote', async () => {
		sendEmail.mockClear()
		const { owner, organization } = await setup(true, 'We ended it for now.')
		const first = await notifyLabsWithdrawn(
			{ flagKey: KEY, organizationIds: [organization.id] },
			{ sendEmail: sendEmail as never },
		)
		expect(first).toEqual({ notified: 1 })
		expect(sendEmail).toHaveBeenCalledTimes(1)
		const call = sendEmail.mock.calls[0] as unknown as [{ to: string }]
		expect(call[0].to).toBe(owner.email)
		const [notice] = await db
			.select()
			.from(Notification)
			.where(eq(Notification.organizationId, organization.id))
		expect(notice).toMatchObject({ type: 'plan-labs-withdrawn' })
		expect(JSON.parse(notice!.payload)).toMatchObject({
			title: 'Quick reorder',
			notice: 'We ended it for now.',
		})
		// A second call tells nobody twice.
		const again = await notifyLabsWithdrawn(
			{ flagKey: KEY, organizationIds: [organization.id] },
			{ sendEmail: sendEmail as never },
		)
		expect(again).toEqual({ notified: 0 })
		expect(sendEmail).toHaveBeenCalledTimes(1)
	})

	it('tells nobody about a preview that was not withdrawn', async () => {
		sendEmail.mockClear()
		const { organization } = await setup(false, null)
		const result = await notifyLabsWithdrawn(
			{ flagKey: KEY, organizationIds: [organization.id] },
			{ sendEmail: sendEmail as never },
		)
		expect(result).toEqual({ notified: 0 })
		expect(sendEmail).not.toHaveBeenCalled()
	})
})
