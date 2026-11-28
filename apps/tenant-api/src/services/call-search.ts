import { and, desc, eq, gte, gt, isNull, lte, ne, or, sql } from 'drizzle-orm'
import { CALL_OUTCOMES } from '@repo/phone-agent'
import { customers, type TenantDatabase, voiceCalls } from '@repo/tenant-db'
import { z } from 'zod'

/**
 * Transcript search across calls (#200). Only calls still inside their
 * retention are searched: a transcript past `transcript_expires_at` (waiting for
 * the daily purge) is gone as far as search is concerned, and so is a call the
 * worker never finished once it is older than the fallback retention.
 *
 * The match is a plain substring test on each turn's text and on the summary,
 * done by SQLite over the calls of the chosen window. No second copy of the
 * transcripts is kept (a full-text index would hold one that retention and
 * erasure then have to purge too), and no caller number or name is searched:
 * only the words said and the summary.
 */

/** A call without an expiry is as old as the purge's fallback: 90 days. */
const UNFINISHED_RETENTION_DAYS = 90
const DAY_MS = 86_400_000
const SNIPPET_RADIUS = 70

const dateParam = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?$/)
	.transform(
		(value) => new Date(value.length === 10 ? `${value}T00:00:00Z` : value),
	)
	.refine((date) => !Number.isNaN(date.getTime()))

const CURSOR_PATTERN = /^(\d{1,12})\.([0-9a-f-]{36})$/

export const callSearchSchema = z.object({
	q: z.string().trim().min(2).max(80),
	from: dateParam.optional(),
	/** Inclusive: a bare date means the end of that day. */
	to: dateParam.optional(),
	outcome: z.enum(CALL_OUTCOMES).optional(),
	scopeId: z.string().trim().min(1).max(64).optional(),
	cursor: z.string().regex(CURSOR_PATTERN).optional(),
	limit: z.coerce.number().int().min(1).max(50).default(20),
})
export type CallSearchQuery = z.infer<typeof callSearchSchema>

export type CallSearchHit = {
	id: string
	startedAt: string
	outcome: (typeof CALL_OUTCOMES)[number] | null
	scopeId: string | null
	callerPhone: string | null
	customerName: string | null
	summary: string | null
	/** The words around the first match, never the whole transcript. */
	snippet: string | null
	/** Index of the matching transcript turn, to open the call there. */
	turn: number | null
}

export function snippetAround(
	text: string,
	query: string,
	radius = SNIPPET_RADIUS,
): string {
	const at = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase())
	if (at < 0) return text.slice(0, radius * 2)
	const start = Math.max(0, at - radius)
	const end = Math.min(text.length, at + query.length + radius)
	return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`
}

export async function searchCalls(
	db: TenantDatabase,
	query: CallSearchQuery,
	now: number,
): Promise<{ hits: CallSearchHit[]; nextCursor: string | null }> {
	const needle = query.q.toLowerCase()
	const to =
		query.to && query.to.getUTCHours() === 0 && query.to.getUTCMinutes() === 0
			? new Date(query.to.getTime() + DAY_MS - 1)
			: query.to
	const cursor = query.cursor ? CURSOR_PATTERN.exec(query.cursor) : null
	const filters = [
		ne(voiceCalls.transcript, sql`'[]'`),
		// Inside retention only.
		or(
			gt(voiceCalls.transcriptExpiresAt, new Date(now)),
			and(
				isNull(voiceCalls.transcriptExpiresAt),
				gt(
					voiceCalls.startedAt,
					new Date(now - UNFINISHED_RETENTION_DAYS * DAY_MS),
				),
			),
		),
		or(
			sql`exists (select 1 from json_each(${voiceCalls.transcript}) where instr(lower(json_extract(value, '$.text')), ${needle}) > 0)`,
			sql`instr(lower(coalesce(${voiceCalls.summary}, '')), ${needle}) > 0`,
		),
		query.from ? gte(voiceCalls.startedAt, query.from) : undefined,
		to ? lte(voiceCalls.startedAt, to) : undefined,
		query.outcome ? eq(voiceCalls.outcome, query.outcome) : undefined,
		query.scopeId ? eq(voiceCalls.scopeId, query.scopeId) : undefined,
		cursor
			? or(
					sql`${voiceCalls.startedAt} < ${Number(cursor[1])}`,
					and(
						sql`${voiceCalls.startedAt} = ${Number(cursor[1])}`,
						sql`${voiceCalls.id} < ${cursor[2]}`,
					),
				)
			: undefined,
	].filter((value) => value !== undefined)

	const rows = await db
		.select({
			id: voiceCalls.id,
			startedAt: voiceCalls.startedAt,
			outcome: voiceCalls.outcome,
			scopeId: voiceCalls.scopeId,
			callerPhone: voiceCalls.callerPhone,
			customerName: customers.name,
			summary: voiceCalls.summary,
			transcript: voiceCalls.transcript,
		})
		.from(voiceCalls)
		.leftJoin(customers, eq(customers.id, voiceCalls.customerId))
		.where(and(...filters))
		.orderBy(desc(voiceCalls.startedAt), desc(voiceCalls.id))
		.limit(query.limit)

	const hits = rows.map((row): CallSearchHit => {
		const turns = row.transcript ?? []
		const turn = turns.findIndex((entry) =>
			entry.text.toLocaleLowerCase().includes(needle),
		)
		return {
			id: row.id,
			startedAt: row.startedAt.toISOString(),
			outcome: row.outcome,
			scopeId: row.scopeId,
			callerPhone: row.callerPhone,
			customerName: row.customerName,
			summary: row.summary,
			snippet:
				turn >= 0
					? snippetAround(turns[turn]!.text, query.q)
					: row.summary
						? snippetAround(row.summary, query.q)
						: null,
			turn: turn >= 0 ? turn : null,
		}
	})
	const last = rows.at(-1)
	return {
		hits,
		nextCursor:
			last && rows.length === query.limit
				? `${Math.floor(last.startedAt.getTime() / 1000)}.${last.id}`
				: null,
	}
}
