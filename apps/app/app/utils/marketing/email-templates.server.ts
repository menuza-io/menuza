import {
	createEmailBlockId,
	emailBlocksSchema,
	type EmailBlock,
} from '@repo/common/email-blocks'
import {
	and,
	count,
	db,
	desc,
	eq,
	MarketingEmailTemplate,
} from '@repo/database'
import {
	EMAIL_TEMPLATE_LIMIT,
	EMAIL_TEMPLATE_NAME_MAX,
} from './email-template-limits.ts'

/**
 * An organization's own saved email layouts. Control plane only: a template
 * is a name and the designer's blocks, never an audience, coupon or schedule,
 * and it holds no guest data. Starting from a template copies it (fresh block
 * ids), so editing a template later never
 * changes a message already saved or sent.
 */

export { EMAIL_TEMPLATE_LIMIT, EMAIL_TEMPLATE_NAME_MAX }

export type EmailTemplateError =
	| 'template_limit_reached'
	| 'template_name_taken'
	| 'template_not_found'
	| 'invalid_name'
	| 'invalid_blocks'

export type EmailTemplate = {
	id: string
	name: string
	blocks: EmailBlock[]
	updatedAt: string
}

export type EmailTemplateResult<T> =
	{ ok: true; value: T } | { ok: false; error: EmailTemplateError }

const fail = (error: EmailTemplateError) => ({ ok: false as const, error })

function cleanName(value: unknown): string | null {
	if (typeof value !== 'string') return null
	const name = value.replace(/\s+/g, ' ').trim()
	return name.length > 0 && name.length <= EMAIL_TEMPLATE_NAME_MAX ? name : null
}

/** Stored or posted blocks, strictly: a template never keeps a malformed block. */
export function parseTemplateBlocks(value: unknown): EmailBlock[] | null {
	let raw = value
	if (typeof value === 'string') {
		try {
			raw = JSON.parse(value)
		} catch {
			return null
		}
	}
	const parsed = emailBlocksSchema.safeParse(raw)
	return parsed.success && parsed.data.length > 0 ? parsed.data : null
}

function toTemplate(row: {
	id: string
	name: string
	blocks: string
	updatedAt: Date
}): EmailTemplate | null {
	const blocks = parseTemplateBlocks(row.blocks)
	return blocks
		? {
				id: row.id,
				name: row.name,
				blocks,
				updatedAt: row.updatedAt.toISOString(),
			}
		: null
}

function isUniqueNameError(error: unknown) {
	const text = `${(error as Error)?.message ?? ''} ${(error as { cause?: Error })?.cause?.message ?? ''}`
	return /UNIQUE constraint failed/i.test(text)
}

/** Case-folded, Unicode-normalized key: "Été" and "été" are the same name. */
function nameKey(name: string) {
	return name.normalize('NFC').toLowerCase()
}

async function takenNameKeys(organizationId: string, exceptId?: string) {
	const rows = await db
		.select({
			id: MarketingEmailTemplate.id,
			name: MarketingEmailTemplate.name,
		})
		.from(MarketingEmailTemplate)
		.where(eq(MarketingEmailTemplate.organizationId, organizationId))
	return new Set(
		rows.filter((row) => row.id !== exceptId).map((row) => nameKey(row.name)),
	)
}

async function nameTaken(
	organizationId: string,
	name: string,
	exceptId?: string,
) {
	return (await takenNameKeys(organizationId, exceptId)).has(nameKey(name))
}

export async function listEmailTemplates(
	organizationId: string,
): Promise<EmailTemplate[]> {
	const rows = await db
		.select()
		.from(MarketingEmailTemplate)
		.where(eq(MarketingEmailTemplate.organizationId, organizationId))
		.orderBy(desc(MarketingEmailTemplate.updatedAt))
		.limit(EMAIL_TEMPLATE_LIMIT)
	return rows.flatMap((row) => {
		const template = toTemplate(row)
		return template ? [template] : []
	})
}

export async function createEmailTemplate(input: {
	organizationId: string
	userId: string
	name: unknown
	blocks: unknown
}): Promise<EmailTemplateResult<EmailTemplate>> {
	const name = cleanName(input.name)
	if (!name) return fail('invalid_name')
	const blocks = parseTemplateBlocks(input.blocks)
	if (!blocks) return fail('invalid_blocks')

	const [{ total } = { total: 0 }] = await db
		.select({ total: count() })
		.from(MarketingEmailTemplate)
		.where(eq(MarketingEmailTemplate.organizationId, input.organizationId))
	if (total >= EMAIL_TEMPLATE_LIMIT) return fail('template_limit_reached')
	if (await nameTaken(input.organizationId, name)) {
		return fail('template_name_taken')
	}

	try {
		const [row] = await db
			.insert(MarketingEmailTemplate)
			.values({
				organizationId: input.organizationId,
				name,
				blocks: JSON.stringify(blocks),
				createdById: input.userId,
			})
			.returning()
		// Two concurrent saves can both pass the count above: re-check after the
		// insert and take this one back when it went over the cap.
		if (row) {
			const [{ total: after } = { total: 0 }] = await db
				.select({ total: count() })
				.from(MarketingEmailTemplate)
				.where(eq(MarketingEmailTemplate.organizationId, input.organizationId))
			if (after > EMAIL_TEMPLATE_LIMIT) {
				await db
					.delete(MarketingEmailTemplate)
					.where(eq(MarketingEmailTemplate.id, row.id))
				return fail('template_limit_reached')
			}
		}
		const template = row ? toTemplate(row) : null
		return template ? { ok: true, value: template } : fail('invalid_blocks')
	} catch (error) {
		if (isUniqueNameError(error)) return fail('template_name_taken')
		throw error
	}
}

export async function renameEmailTemplate(input: {
	organizationId: string
	id: string
	name: unknown
}): Promise<EmailTemplateResult<EmailTemplate>> {
	const name = cleanName(input.name)
	if (!name) return fail('invalid_name')
	const [existing] = await db
		.select({ id: MarketingEmailTemplate.id })
		.from(MarketingEmailTemplate)
		.where(
			and(
				eq(MarketingEmailTemplate.id, input.id),
				eq(MarketingEmailTemplate.organizationId, input.organizationId),
			),
		)
		.limit(1)
	if (!existing) return fail('template_not_found')
	if (await nameTaken(input.organizationId, name, input.id)) {
		return fail('template_name_taken')
	}
	try {
		const [row] = await db
			.update(MarketingEmailTemplate)
			.set({ name })
			.where(
				and(
					eq(MarketingEmailTemplate.id, input.id),
					eq(MarketingEmailTemplate.organizationId, input.organizationId),
				),
			)
			.returning()
		const template = row ? toTemplate(row) : null
		return template ? { ok: true, value: template } : fail('template_not_found')
	} catch (error) {
		if (isUniqueNameError(error)) return fail('template_name_taken')
		throw error
	}
}

export async function duplicateEmailTemplate(input: {
	organizationId: string
	userId: string
	id: string
}): Promise<EmailTemplateResult<EmailTemplate>> {
	const [source] = await db
		.select()
		.from(MarketingEmailTemplate)
		.where(
			and(
				eq(MarketingEmailTemplate.id, input.id),
				eq(MarketingEmailTemplate.organizationId, input.organizationId),
			),
		)
		.limit(1)
	if (!source) return fail('template_not_found')
	const blocks = parseTemplateBlocks(source.blocks)
	if (!blocks) return fail('invalid_blocks')

	// "Name (copy)", then "Name (copy 2)", … the first free one within the
	// name limit. A concurrent duplicate can still take it: retry on that.
	const taken = await takenNameKeys(input.organizationId)
	for (let attempt = 1; attempt <= EMAIL_TEMPLATE_LIMIT + 1; attempt++) {
		const suffix = attempt === 1 ? ' (copy)' : ` (copy ${attempt})`
		const name = `${source.name.slice(0, EMAIL_TEMPLATE_NAME_MAX - suffix.length)}${suffix}`
		if (taken.has(nameKey(name))) continue
		const created = await createEmailTemplate({
			organizationId: input.organizationId,
			userId: input.userId,
			name,
			blocks,
		})
		if (created.ok || created.error !== 'template_name_taken') return created
	}
	return fail('template_name_taken')
}

export async function deleteEmailTemplate(input: {
	organizationId: string
	id: string
}): Promise<EmailTemplateResult<true>> {
	const rows = await db
		.delete(MarketingEmailTemplate)
		.where(
			and(
				eq(MarketingEmailTemplate.id, input.id),
				eq(MarketingEmailTemplate.organizationId, input.organizationId),
			),
		)
		.returning({ id: MarketingEmailTemplate.id })
	return rows.length > 0
		? { ok: true, value: true }
		: fail('template_not_found')
}

/** The blocks of a template as a new message's starting point: a copy. */
export async function startFromEmailTemplate(input: {
	organizationId: string
	id: string
}): Promise<EmailTemplateResult<EmailBlock[]>> {
	const [row] = await db
		.select()
		.from(MarketingEmailTemplate)
		.where(
			and(
				eq(MarketingEmailTemplate.id, input.id),
				eq(MarketingEmailTemplate.organizationId, input.organizationId),
			),
		)
		.limit(1)
	if (!row) return fail('template_not_found')
	const blocks = parseTemplateBlocks(row.blocks)
	if (!blocks) return fail('invalid_blocks')
	const fresh = blocks.map((block) => ({ ...block, id: createEmailBlockId() }))
	return { ok: true, value: fresh as EmailBlock[] }
}
