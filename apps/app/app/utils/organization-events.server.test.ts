import {
	AuditLogRetentionPolicy,
	OrganizationEvent,
	db,
	eq,
	desc,
} from '@repo/database'
import { describe, expect, it, vi } from 'vitest'
import { setupTestOrgWithUser } from '#tests/test-utils.ts'
import {
	pruneOrganizationEvents,
	recordOrganizationEvent,
} from './organization-events.server.ts'

async function events(organizationId: string) {
	return db
		.select()
		.from(OrganizationEvent)
		.where(eq(OrganizationEvent.organizationId, organizationId))
		.orderBy(desc(OrganizationEvent.createdAt))
}

describe('organization event writer (#279)', () => {
	it('writes ids, states and dates, and refuses a key that could carry guest data', async () => {
		const { organization } = await setupTestOrgWithUser('admin')
		const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)

		expect(
			await recordOrganizationEvent({
				organizationId: organization.id,
				kind: 'billing_payment_failed',
				payload: { invoiceId: 'in_1', attemptCount: 1 },
			}),
		).toBe(true)

		// A guest field on an otherwise valid payload: nothing is written.
		expect(
			await recordOrganizationEvent({
				organizationId: organization.id,
				kind: 'billing_payment_failed',
				payload: { invoiceId: 'in_2', attemptCount: 1, guestName: 'Jane Doe' },
			}),
		).toBe(false)
		expect(
			await recordOrganizationEvent({
				organizationId: organization.id,
				kind: 'payout_failed',
				payload: {
					accountId: 'a',
					payoutId: 'p',
					failureCode: null,
					customerEmail: 'jane@guest.example',
				},
			}),
		).toBe(false)
		// An unknown kind is refused too.
		expect(
			await recordOrganizationEvent({
				organizationId: organization.id,
				kind: 'guest_complained' as never,
				payload: {},
			}),
		).toBe(false)

		const rows = await events(organization.id)
		expect(rows).toHaveLength(1)
		expect(JSON.stringify(rows)).not.toMatch(/Jane|guest\.example/)
		// The log names the kind only, never the payload.
		expect(JSON.stringify(error.mock.calls)).not.toMatch(/Jane|guest\.example/)
		error.mockRestore()
	})

	it('writes a retried webhook once', async () => {
		const { organization } = await setupTestOrgWithUser('admin')
		for (let attempt = 0; attempt < 3; attempt++) {
			await recordOrganizationEvent({
				organizationId: organization.id,
				kind: 'payout_failed',
				payload: {
					accountId: 'acct_1',
					payoutId: 'po_1',
					failureCode: 'account_closed',
				},
				dedupeKey: 'payout-failed:po_1',
			})
		}
		expect(await events(organization.id)).toHaveLength(1)
	})

	it("keeps events for the organization's audit retention period", async () => {
		const a = await setupTestOrgWithUser('admin')
		const b = await setupTestOrgWithUser('admin')
		const day = 86_400_000
		const at = (days: number) => new Date(Date.now() - days * day)
		await db.insert(AuditLogRetentionPolicy).values({
			organizationId: b.organization.id,
			retentionDays: 30,
		})
		for (const [org, days] of [
			[a.organization.id, 400],
			[a.organization.id, 300],
			[b.organization.id, 40],
			[b.organization.id, 20],
		] as const) {
			await recordOrganizationEvent({
				organizationId: org,
				kind: 'reminder_sent',
				payload: { reminderKind: `r${days}` },
				dedupeKey: `k${days}`,
				at: at(days),
			})
		}
		expect(await pruneOrganizationEvents()).toBe(2)
		expect(
			(await events(a.organization.id)).map(
				(row) =>
					(JSON.parse(row.payload) as { reminderKind: string }).reminderKind,
			),
		).toEqual(['r300'])
		expect(
			(await events(b.organization.id)).map(
				(row) =>
					(JSON.parse(row.payload) as { reminderKind: string }).reminderKind,
			),
		).toEqual(['r20'])
	})
})
