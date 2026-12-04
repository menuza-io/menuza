import {
	LOYALTY_ADJUSTMENT_REASONS,
	LOYALTY_EARN_METHODS,
	LOYALTY_ERROR_CODES,
	LOYALTY_LEDGER_TYPES,
	LOYALTY_PROGRAM_STATUSES,
	LOYALTY_UNIT_LABELS,
} from '@repo/common/loyalty'
import { z } from 'zod'

/** Shapes of the regional `/operator/loyalty` answers, checked in the browser. */
export const programSchema = z.object({
	program: z.object({
		status: z.enum(LOYALTY_PROGRAM_STATUSES),
		unitLabel: z.enum(LOYALTY_UNIT_LABELS),
		earnMethod: z.enum(LOYALTY_EARN_METHODS),
		earnPoints: z.number(),
		earnPerMinor: z.number(),
		currency: z.string().nullable(),
		minimumSpendMinor: z.number(),
		timeZone: z.string(),
		welcomePoints: z.number(),
		updatedAt: z.number().nullable(),
	}),
})

const memberRow = z.object({
	customerId: z.string(),
	name: z.string(),
	phone: z.string().nullable(),
	balance: z.number(),
	lifetimeEarned: z.number(),
})

export const membersSchema = z.object({
	members: z.array(memberRow),
	total: z.number(),
	page: z.number(),
	limit: z.number(),
})

const ledgerRow = z.object({
	id: z.string(),
	points: z.number(),
	balanceAfter: z.number(),
	type: z.enum(LOYALTY_LEDGER_TYPES),
	reason: z.enum(LOYALTY_ADJUSTMENT_REASONS).nullable(),
	source: z.string().nullable(),
	createdAt: z.number(),
})

export const memberDetailSchema = z.object({
	member: memberRow.extend({ history: z.array(ledgerRow) }),
})

export const adjustResultSchema = z.object({
	balance: z.number(),
	replayed: z.boolean(),
	entry: ledgerRow,
})

export type MemberRow = z.infer<typeof memberRow>
export type LedgerRow = z.infer<typeof ledgerRow>

/** The error code of a failed answer, when it is one the page can explain. */
export function knownErrorCode(
	body: unknown,
): (typeof LOYALTY_ERROR_CODES)[number] | null {
	const parsed = z.object({ error: z.string() }).safeParse(body)
	if (!parsed.success) return null
	return LOYALTY_ERROR_CODES.find((code) => code === parsed.data.error) ?? null
}
