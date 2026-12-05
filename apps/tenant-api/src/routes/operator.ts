import { and, count, desc, eq, inArray, notInArray } from 'drizzle-orm'
import { Hono, type Context } from 'hono'
import { jwtVerify } from 'jose'
import { randomUUID } from 'node:crypto'
import { brand } from '@repo/config/brand'
import {
	checkBroadcast,
	hasBlockingProblems,
} from '@repo/common/broadcast-checks'
import { emailBlocksSchema, parseEmailBlocks } from '@repo/common/email-blocks'
import {
	classifyStoredRules,
	loyaltyAudienceSchema,
	readLoyaltyAudience,
	type LoyaltyAudienceFilter,
} from '@repo/common/loyalty'
import {
	getOciMarketingMetrics,
	isOciEngagementLoggingConfigured,
} from '@repo/email'
import {
	customers,
	getTenantDb,
	loyaltyTiers,
	marketingCampaigns,
	marketingMessages,
} from '@repo/tenant-db'
import { z } from 'zod'
import { isLoyaltyEnabled } from '../lib/loyalty-flag.ts'
import { getBearerToken, getOperatorToken } from '../lib/secrets.ts'
import {
	broadcastLease,
	dispatchBroadcast,
} from '../services/broadcast-dispatch.ts'
import {
	cancelCampaign,
	deleteCampaign,
	duplicateCampaign,
	retargetCampaign,
	updateCampaign,
	type CampaignActionError,
} from '../services/campaign-actions.ts'
import {
	reserveTestSend,
	sendTestEmail,
} from '../services/broadcast-test-send.ts'
import { ensureEmailEngagementSynced } from '../services/email-engagement-sync.ts'
import {
	erasePerson,
	PersonErasureError,
} from '../services/person-erasure-service.ts'

export const operatorRoutes = new Hono()

const OPERATOR_LIST_LIMIT = 100

/**
 * Browser-held operator tokens name the one area they were minted for (the
 * App checks a different permission per page). A token with an `area` is
 * accepted only by routes that pass that same area, so the weakest page's
 * permission cannot unlock another area's routes. Tokens without an `area` are
 * the server-side ones App signs per request and never hands to a browser.
 *
 * This is the only verifier for `tenant-api-operator` tokens: every
 * `/operator/*` route except the staffing ones (their own audience, see
 * `lib/staff-auth.ts`) must authenticate here, so a token bound to an area or
 * a scope is refused by default on any route that does not name it
 * (`operator.area-binding.test.ts` walks every route).
 */
export type OperatorArea = 'marketing' | 'customers' | 'automations'

export async function authenticateOperator(
	c: Context,
	scope?: 'mailbox' | 'phone_calls' | 'funnel',
	area?: OperatorArea,
) {
	const token = getBearerToken(c.req.header('Authorization')) || null
	if (!token) {
		throw c.json({ error: 'Unauthorized' }, 401)
	}

	const operatorToken = getOperatorToken()
	if (operatorToken.length < 16) {
		throw c.json({ error: 'Not configured' }, 503)
	}

	let decoded: {
		orgId: string
		role: string
		sub?: string
		scope?: string
		area?: string
		canUpdate?: boolean
		canDelete?: boolean
		/**
		 * Minted only for members holding `read:form_restricted:any` (#357): may
		 * read, export and unrestrict responses of a restricted form.
		 */
		restrictedForms?: boolean
		/**
		 * Signed only by the loyalty page loader, after it checked the
		 * `loyalty.enabled` flag. `/operator/loyalty/*` needs it.
		 */
		loyalty?: boolean
		/**
		 * Signed by App for a test send only: the operator's own address. It is
		 * read from here, never from a request body.
		 */
		testEmail?: string
	}
	try {
		const secret = new TextEncoder().encode(operatorToken)
		const { payload } = await jwtVerify(token, secret, {
			audience: 'tenant-api-operator',
			issuer: brand.shortName,
			algorithms: ['HS256'],
			requiredClaims: ['exp'],
		})
		decoded = payload as typeof decoded
	} catch (error) {
		console.error('Operator token verification failed:', error)
		throw c.json({ error: 'Unauthorized' }, 401)
	}

	if (
		!decoded.orgId ||
		decoded.role !== 'operator' ||
		decoded.scope !== scope ||
		(decoded.area !== undefined && decoded.area !== area)
	) {
		throw c.json({ error: 'Unauthorized' }, 401)
	}

	return decoded
}

/**
 * Refuses a write unless the token carries the claim App mints only for people
 * who hold the matching update or delete permission. A token without it (the
 * read-only one a browser may hold) can list but not change anything.
 */
export function requireOperatorClaim(
	c: Context,
	auth: { canUpdate?: boolean; canDelete?: boolean },
	claim: 'canUpdate' | 'canDelete',
) {
	return auth[claim] === true ? null : c.json({ error: 'Forbidden' }, 403)
}

const updateCustomerSchema = z.object({
	name: z.string().min(1, 'Name is required').max(100, 'Name is too long'),
	email: z
		.string()
		.email('Invalid email address')
		.nullable()
		.optional()
		.transform((val) => val || null),
})

operatorRoutes.get('/customers', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'customers')
	} catch (response) {
		return response as Response
	}

	const { orgId } = auth
	try {
		const db = await getTenantDb(orgId)
		const page = Math.max(
			1,
			Number.parseInt(c.req.query('page') || '1', 10) || 1,
		)
		const limit = Math.min(
			500,
			Math.max(1, Number.parseInt(c.req.query('limit') || '100', 10) || 100),
		)
		const offset = (page - 1) * limit

		const [totalCountResult] = await db
			.select({ value: count() })
			.from(customers)
		const orgCustomers = await db
			.select({
				id: customers.id,
				name: customers.name,
				email: customers.email,
				phone: customers.phone,
				phoneVerified: customers.phoneVerified,
				createdAt: customers.createdAt,
				updatedAt: customers.updatedAt,
			})
			.from(customers)
			.orderBy(desc(customers.createdAt), desc(customers.id))
			.limit(limit)
			.offset(offset)
			.all()

		return c.json({
			customers: orgCustomers,
			total: totalCountResult?.value ?? orgCustomers.length,
			page,
			limit,
		})
	} catch (error) {
		console.error('Error fetching customers:', error)
		return c.json({ error: 'Tenant Database unavailable' }, 500)
	}
})

operatorRoutes.patch('/customers/:customerId', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'customers')
	} catch (response) {
		return response as Response
	}
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied

	const { orgId } = auth
	const customerId = c.req.param('customerId')

	let body: z.infer<typeof updateCustomerSchema>
	try {
		body = updateCustomerSchema.parse(await c.req.json())
	} catch (error) {
		if (error instanceof z.ZodError) {
			return c.json(
				{ error: error.issues[0]?.message ?? 'Invalid request body' },
				400,
			)
		}
		return c.json({ error: 'Invalid request body' }, 400)
	}

	try {
		const db = await getTenantDb(orgId)
		const [updated] = await db
			.update(customers)
			.set({
				name: body.name,
				email: body.email,
				updatedAt: new Date(),
			})
			.where(eq(customers.id, customerId))
			.returning({
				id: customers.id,
				name: customers.name,
				email: customers.email,
				phone: customers.phone,
				phoneVerified: customers.phoneVerified,
				createdAt: customers.createdAt,
				updatedAt: customers.updatedAt,
			})

		if (!updated) {
			return c.json({ error: 'Customer not found' }, 404)
		}

		return c.json({ customer: updated })
	} catch (error) {
		console.error('Error updating customer:', error)
		return c.json({ error: 'Tenant Database unavailable' }, 500)
	}
})

/**
 * Erase everything the regional database holds about one customer (sessions,
 * subscriptions, saved cards, journeys, messages, calls, and the order and
 * form links). Needs a token minted with `canDelete`. Idempotent: an unknown or
 * already-erased customer answers 200 with `alreadyErased: true`, so the call
 * cannot be used to probe for ids.
 */
operatorRoutes.post('/customers/:customerId/erase', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'customers')
	} catch (response) {
		return response as Response
	}
	if (auth.canDelete !== true) {
		return c.json({ error: 'Forbidden' }, 403)
	}

	try {
		const db = await getTenantDb(auth.orgId)
		const result = await erasePerson(
			db,
			{ customerId: c.req.param('customerId') },
			{ actorId: auth.sub ?? 'operator' },
		)
		return c.json({ success: true, ...result })
	} catch (error) {
		if (error instanceof PersonErasureError) {
			return c.json(
				{ error: error.message, code: error.code, erased: error.erased },
				error.status,
			)
		}
		console.error('Error erasing customer:', error)
		return c.json({ error: 'Tenant Database unavailable' }, 500)
	}
})

operatorRoutes.get('/marketing/metrics', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}

	const { orgId } = auth
	try {
		await ensureEmailEngagementSynced(orgId)
		const db = await getTenantDb(orgId)

		// SQL aggregation using indexed marketing_messages.status column
		const [sentResult, openedResult, clickedResult, activeCampaigns] =
			await Promise.all([
				db
					.select({ count: count() })
					.from(marketingMessages)
					.where(
						inArray(marketingMessages.status, ['Sent', 'Opened', 'Clicked']),
					)
					.all(),
				db
					.select({ count: count() })
					.from(marketingMessages)
					.where(inArray(marketingMessages.status, ['Opened', 'Clicked']))
					.all(),
				db
					.select({ count: count() })
					.from(marketingMessages)
					.where(eq(marketingMessages.status, 'Clicked'))
					.all(),
				db
					.select({ count: count() })
					.from(marketingCampaigns)
					.where(eq(marketingCampaigns.status, 'Processing'))
					.all(),
			])

		const emailsSent = sentResult[0]?.count || 0
		const openCount = openedResult[0]?.count || 0
		const clickCount = clickedResult[0]?.count || 0

		let openRate = emailsSent > 0 ? (openCount / emailsSent) * 100 : 0
		let clickRate = emailsSent > 0 ? (clickCount / emailsSent) * 100 : 0
		let reportedEmailsSent = emailsSent

		const ociMetrics = await getOciMarketingMetrics()
		if (ociMetrics && !isOciEngagementLoggingConfigured()) {
			reportedEmailsSent = ociMetrics.emailsSent
			openRate = Number.parseFloat(ociMetrics.openRate)
			clickRate = Number.parseFloat(ociMetrics.clickRate)
		}

		return c.json({
			metrics: {
				emailsSent: reportedEmailsSent,
				openRate: openRate.toFixed(1),
				clickRate: clickRate.toFixed(1),
				activeCampaigns: activeCampaigns[0]?.count || 0,
			},
		})
	} catch (error) {
		console.error('Error fetching marketing metrics:', error)
		return c.json({ error: 'Tenant Database unavailable' }, 500)
	}
})

operatorRoutes.get('/marketing/campaigns', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}

	const { orgId } = auth
	try {
		const db = await getTenantDb(orgId)
		const [totalRow] = await db
			.select({ total: count() })
			.from(marketingCampaigns)
		const total = totalRow?.total ?? 0
		const campaigns = await db
			.select()
			.from(marketingCampaigns)
			.orderBy(desc(marketingCampaigns.createdAt))
			.limit(OPERATOR_LIST_LIMIT)
			.all()
		return c.json({
			campaigns,
			pagination: {
				limit: OPERATOR_LIST_LIMIT,
				total,
				truncated: total > OPERATOR_LIST_LIMIT,
			},
		})
	} catch (error) {
		console.error('Error fetching marketing campaigns:', error)
		return c.json({ error: 'Tenant Database unavailable' }, 500)
	}
})

/**
 * The campaign without its recipients: no customer name, email or phone. The
 * App server reads this (for the coupon description and the breadcrumb); the
 * recipient list is read by the browser from the detail route below.
 */
operatorRoutes.get('/marketing/campaigns/:campaignId/summary', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}

	try {
		const db = await getTenantDb(auth.orgId)
		const [campaign] = await db
			.select({
				id: marketingCampaigns.id,
				name: marketingCampaigns.name,
			})
			.from(marketingCampaigns)
			.where(eq(marketingCampaigns.id, c.req.param('campaignId')))

		if (!campaign) {
			return c.json({ error: 'Campaign not found' }, 404)
		}

		return c.json({
			campaign: {
				id: campaign.id,
				name: campaign.name,
			},
		})
	} catch (error) {
		console.error('Error fetching marketing campaign summary:', error)
		return c.json({ error: 'Tenant Database unavailable' }, 500)
	}
})

/** The stored loyalty rule as the editor sees it (the shared absent/damaged rule). */
function storedLoyaltyView(
	rules: unknown,
): LoyaltyAudienceFilter | 'invalid' | null {
	const stored = classifyStoredRules(rules)
	if (stored.status === 'absent') return null
	if (stored.status === 'damaged') return 'invalid'
	const read = readLoyaltyAudience(stored.rules.loyalty)
	if (read.status === 'filter') return read.filter
	return read.status === 'invalid' ? 'invalid' : null
}

/**
 * The message and its settings, never a recipient: what the App reads to
 * prefill the edit page, so no customer data crosses to the control plane.
 */
operatorRoutes.get('/marketing/campaigns/:campaignId/message', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}

	try {
		const db = await getTenantDb(auth.orgId)
		const [campaign] = await db
			.select()
			.from(marketingCampaigns)
			.where(eq(marketingCampaigns.id, c.req.param('campaignId')))
		if (!campaign) {
			return c.json({ error: 'Campaign not found' }, 404)
		}
		const rules =
			typeof campaign.segmentationRules === 'string'
				? safeJson(campaign.segmentationRules)
				: campaign.segmentationRules
		return c.json({
			campaign: {
				id: campaign.id,
				name: campaign.name,
				status: campaign.status,
				channel: campaign.channel,
				subject: campaign.subject,
				content: campaign.content,
				contentBlocks: campaign.contentBlocks,
				audience: (rules as { audience?: string } | null)?.audience ?? 'all',
				// The stored narrowing, so the editor can prefill it: a filter, null
				// when there is none, or 'invalid' when what is stored cannot be read
				// (the editor must keep it as it is, never show it as empty).
				// The raw stored value: parsing it first would turn damaged text into
				// null, which reads as no rule.
				loyalty: storedLoyaltyView(campaign.segmentationRules),
				scheduledAt: campaign.scheduledAt,
			},
		})
	} catch (error) {
		console.error('Error fetching marketing campaign message:', error)
		return c.json({ error: 'Tenant Database unavailable' }, 500)
	}
})

operatorRoutes.get('/marketing/campaigns/:campaignId', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}

	const { orgId } = auth
	const campaignId = c.req.param('campaignId')

	try {
		await ensureEmailEngagementSynced(orgId)
		const db = await getTenantDb(orgId)
		const [campaign] = await db
			.select()
			.from(marketingCampaigns)
			.where(eq(marketingCampaigns.id, campaignId))

		if (!campaign) {
			return c.json({ error: 'Campaign not found' }, 404)
		}

		const recipients = await db
			.select({
				id: marketingMessages.id,
				status: marketingMessages.status,
				sentAt: marketingMessages.sentAt,
				openedAt: marketingMessages.openedAt,
				clickedAt: marketingMessages.clickedAt,
				name: customers.name,
				email: customers.email,
				phone: customers.phone,
			})
			.from(marketingMessages)
			.innerJoin(customers, eq(marketingMessages.customerId, customers.id))
			.where(eq(marketingMessages.campaignId, campaignId))
			.orderBy(desc(marketingMessages.sentAt))
			.limit(OPERATOR_LIST_LIMIT)

		const [recipientTotalRow] = await db
			.select({ total: count() })
			.from(marketingMessages)
			.where(eq(marketingMessages.campaignId, campaignId))
		const recipientTotal = recipientTotalRow?.total ?? 0
		const [retargetRow] = await db
			.select({ id: marketingCampaigns.id })
			.from(marketingCampaigns)
			.where(
				and(
					eq(marketingCampaigns.retargetOfCampaignId, campaignId),
					notInArray(marketingCampaigns.status, ['Failed', 'Cancelled']),
				),
			)
			.limit(1)

		const segmentationRules = (
			typeof campaign.segmentationRules === 'string'
				? safeJson(campaign.segmentationRules)
				: campaign.segmentationRules
		) as { audience?: string; loyalty?: unknown } | null | undefined

		return c.json({
			campaign: {
				id: campaign.id,
				name: campaign.name,
				status: campaign.status,
				channel: campaign.channel,
				subject: campaign.subject,
				content: campaign.content,
				contentBlocks: campaign.contentBlocks,
				contentHtml: campaign.contentHtml,
				targetAudienceCount: campaign.targetAudienceCount,
				audience: segmentationRules?.audience ?? 'all',
				loyalty: segmentationRules?.loyalty ?? null,
				createdAt: campaign.createdAt,
				scheduledAt: campaign.scheduledAt,
				/** When it finished (a Completed broadcast is not written again). */
				finishedAt: campaign.status === 'Completed' ? campaign.updatedAt : null,
				retargetOfCampaignId: campaign.retargetOfCampaignId,
				retargetedByCampaignId: retargetRow?.id ?? null,
				recipients,
				recipientsPagination: {
					limit: OPERATOR_LIST_LIMIT,
					total: recipientTotal,
					truncated: recipientTotal > OPERATOR_LIST_LIMIT,
				},
			},
		})
	} catch (error) {
		console.error('Error fetching marketing campaign:', error)
		return c.json({ error: 'Tenant Database unavailable' }, 500)
	}
})

/**
 * Refuses a loyalty audience rule the organization cannot use: the program flag
 * must be on and a named tier must exist. Null when the rule is fine or absent.
 */
async function loyaltyAudienceProblem(
	c: Context,
	orgId: string,
	rule: LoyaltyAudienceFilter | null | undefined,
	/** The rule already stored: saving it unchanged never needs the flag. */
	stored?: unknown,
) {
	if (!rule) return null
	if (stored !== undefined && JSON.stringify(stored) === JSON.stringify(rule)) {
		return null
	}
	if ((await isLoyaltyEnabled(orgId)) !== true) {
		return c.json({ error: 'loyalty_off' }, 403)
	}
	if (rule.tierId) {
		const db = await getTenantDb(orgId)
		const [tier] = await db
			.select({ id: loyaltyTiers.id })
			.from(loyaltyTiers)
			.where(eq(loyaltyTiers.id, rule.tierId))
			.limit(1)
		if (!tier) return c.json({ error: 'unknown_tier' }, 400)
	}
	return null
}

const createCampaignSchema = z.object({
	name: z.string().trim().min(1, 'Name is required').max(200),
	channel: z.enum(['email', 'sms']),
	audience: z.enum(['all', 'verified', 'unverified']).default('all'),
	/** Narrow by loyalty standing (needs `loyalty.enabled`). */
	loyalty: loyaltyAudienceSchema.nullable().optional(),
	subject: z.string().max(300).optional(),
	content: z.string().min(1, 'Content is required').max(20_000),
	/** JSON array of email designer blocks (source of truth for re-editing). */
	contentBlocks: z
		.string()
		.transform((value, context) => {
			try {
				return emailBlocksSchema.parse(JSON.parse(value))
			} catch {
				context.addIssue({
					code: z.ZodIssueCode.custom,
					message: 'Invalid email blocks',
				})
				return z.NEVER
			}
		})
		.optional()
		.nullable(),
	/** Design-time rendered HTML for email broadcasts. */
	contentHtml: z.string().max(500_000).optional().nullable(),
	scheduledAt: z.string().datetime().optional().nullable(),
})

/**
 * The blocking half of the pre-send check, judged again here so a client that
 * skipped the dialog cannot send an empty message or a placeholder-only push.
 * Warnings are the operator's call and are not checked. Returns the codes.
 */
function blockingBroadcastProblems(message: {
	channel: 'email' | 'sms'
	subject?: string | null
	content: string
	contentHtml?: string | null
	contentBlocks?: z.infer<typeof emailBlocksSchema> | null
}) {
	const problems = checkBroadcast({
		channel: message.channel,
		subject: message.subject,
		content: message.content,
		contentHtml: message.contentHtml,
		blocks: message.contentBlocks,
		hasOffer: false,
		usesCouponTag: false,
		audienceCount: null,
	})
	return hasBlockingProblems(problems)
		? problems
				.filter((item) => item.severity === 'blocking')
				.map((item) => item.code)
		: []
}

operatorRoutes.post('/marketing/campaigns', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied

	const { orgId } = auth
	let body: z.infer<typeof createCampaignSchema>
	try {
		body = createCampaignSchema.parse(await c.req.json())
	} catch (error) {
		if (error instanceof z.ZodError) {
			return c.json(
				{ error: error.issues[0]?.message ?? 'Invalid request body' },
				400,
			)
		}
		return c.json({ error: 'Invalid request body' }, 400)
	}

	const { name, channel, audience, subject, content, scheduledAt } = body
	if (channel === 'sms' && audience === 'unverified') {
		return c.json(
			{ error: 'SMS campaigns can only target verified customers' },
			400,
		)
	}

	const loyaltyProblem = await loyaltyAudienceProblem(c, orgId, body.loyalty)
	if (loyaltyProblem) return loyaltyProblem

	const blocked = blockingBroadcastProblems({
		channel,
		subject,
		content,
		contentHtml: body.contentHtml,
		contentBlocks: body.contentBlocks,
	})
	if (blocked.length > 0) {
		return c.json({ error: 'broadcast_blocked', problems: blocked }, 400)
	}

	try {
		const db = await getTenantDb(orgId)
		const campaignId = randomUUID()
		const isScheduled = scheduledAt && new Date(scheduledAt) > new Date()
		// A scheduled broadcast is started by the regional tick once it is due.
		const status = isScheduled ? 'Scheduled' : 'Processing'
		const lease = broadcastLease(Date.now())

		await db.insert(marketingCampaigns).values({
			id: campaignId,
			name,
			channel,
			subject: subject || null,
			content,
			contentBlocks: body.contentBlocks
				? JSON.stringify(body.contentBlocks)
				: null,
			contentHtml: body.contentHtml || null,
			status,
			segmentationRules: JSON.stringify({
				audience,
				...(body.loyalty ? { loyalty: body.loyalty } : {}),
			}),
			scheduledAt: isScheduled ? new Date(scheduledAt) : null,
			updatedAt: lease,
		})

		if (!isScheduled) {
			// The tick resumes it if this isolate stops mid-send.
			void dispatchBroadcast(orgId, campaignId, lease)
		}

		return c.json({ success: true, campaignId, status })
	} catch (error) {
		console.error('Error creating campaign:', error)
		return c.json({ error: 'Internal Server Error' }, 500)
	}
})

const testSendSchema = z.object({
	channel: z.literal('email'),
	subject: z.string().max(998).nullable().optional(),
	content: z.string().max(100_000),
	contentHtml: z.string().max(500_000).nullable().optional(),
})

operatorRoutes.post('/marketing/test-send', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied
	const to = auth.testEmail
	if (!auth.sub || !to || !z.string().email().safeParse(to).success) {
		return c.json({ error: 'test_send_no_recipient' }, 400)
	}
	const parsed = testSendSchema.safeParse(await c.req.json().catch(() => null))
	if (!parsed.success) return c.json({ error: 'Invalid request body' }, 400)
	const body = parsed.data
	if (body.content.trim() === '' && !body.contentHtml) {
		return c.json(
			{ error: 'broadcast_blocked', problems: ['empty_message'] },
			400,
		)
	}
	try {
		const db = await getTenantDb(auth.orgId)
		if (!(await reserveTestSend(db, auth.sub, 'email'))) {
			return c.json({ error: 'test_send_limited' }, 429)
		}
		const sent = await sendTestEmail({
			orgId: auth.orgId,
			to,
			subject: body.subject ?? null,
			content: body.content,
			contentHtml: body.contentHtml ?? null,
		})
		if (!sent) return c.json({ error: 'test_send_failed' }, 502)
		return c.json({ success: true })
	} catch (error) {
		console.error('Error sending test broadcast:', error)
		return c.json({ error: 'Internal Server Error' }, 500)
	}
})

const ACTION_STATUS: Record<CampaignActionError, 400 | 404 | 409> = {
	not_found: 404,
	campaign_already_sending: 409,
	campaign_not_editable: 409,
	campaign_not_cancellable: 409,
	campaign_not_deletable: 409,
	scheduled_in_past: 400,
	campaign_not_completed: 409,
	retarget_not_supported: 400,
	retarget_too_early: 409,
	already_retargeted: 409,
}

const updateCampaignSchema = z
	.object({
		name: z.string().trim().min(1).max(200).optional(),
		audience: z.enum(['all', 'verified', 'unverified']).optional(),
		/** A loyalty narrowing; null removes it. */
		loyalty: loyaltyAudienceSchema.nullable().optional(),
		subject: z.string().max(300).nullable().optional(),
		content: z.string().min(1).max(20_000).optional(),
		contentBlocks: createCampaignSchema.shape.contentBlocks,
		contentHtml: z.string().max(500_000).nullable().optional(),
		/** A future time schedules it; null makes it a Draft again. */
		scheduledAt: z.string().datetime().nullable().optional(),
		/** Start the send now (Draft or Scheduled becomes Processing). */
		sendNow: z.boolean().optional(),
	})
	.strict()

/**
 * Edit a Draft or Scheduled broadcast. A campaign the tick has claimed is
 * refused `campaign_already_sending`; the write is one compare-and-set on the
 * status that was read, so it cannot race the tick.
 */
operatorRoutes.patch('/marketing/campaigns/:campaignId', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied

	const { orgId } = auth
	const campaignId = c.req.param('campaignId')
	let body: z.infer<typeof updateCampaignSchema>
	try {
		body = updateCampaignSchema.parse(await c.req.json())
	} catch (error) {
		if (error instanceof z.ZodError) {
			return c.json(
				{ error: error.issues[0]?.message ?? 'Invalid request body' },
				400,
			)
		}
		return c.json({ error: 'Invalid request body' }, 400)
	}

	try {
		const db = await getTenantDb(orgId)
		const current = await db
			.select({
				channel: marketingCampaigns.channel,
				segmentationRules: marketingCampaigns.segmentationRules,
				subject: marketingCampaigns.subject,
				content: marketingCampaigns.content,
				contentHtml: marketingCampaigns.contentHtml,
				contentBlocks: marketingCampaigns.contentBlocks,
			})
			.from(marketingCampaigns)
			.where(eq(marketingCampaigns.id, campaignId))
			.get()
		if (!current) return c.json({ error: 'not_found' }, 404)

		// An email's text, HTML and blocks are one message: changing one without
		// the others would send mismatched parts. Send all three (or null the
		// design to make it plain text), or none.
		if (current.channel === 'email') {
			const parts = [body.content, body.contentHtml, body.contentBlocks]
			const given = parts.filter((part) => part !== undefined).length
			if (given !== 0 && given !== 3) {
				return c.json({ error: 'message_parts_incomplete' }, 400)
			}
		}

		const loyaltyProblem = await loyaltyAudienceProblem(
			c,
			orgId,
			body.loyalty,
			(
				(typeof current.segmentationRules === 'string'
					? safeJson(current.segmentationRules)
					: current.segmentationRules) as { loyalty?: unknown } | null
			)?.loyalty,
		)
		if (loyaltyProblem) return loyaltyProblem

		// Judge the audience as it will be after the edit.
		const stored =
			typeof current.segmentationRules === 'string'
				? safeJson(current.segmentationRules)
				: current.segmentationRules
		const storedAudience = (stored as { audience?: string } | null)?.audience
		const audience = body.audience ?? storedAudience ?? 'all'
		if (current.channel === 'sms' && audience === 'unverified') {
			return c.json(
				{ error: 'SMS campaigns can only target verified customers' },
				400,
			)
		}

		if (
			body.sendNow &&
			(current.channel === 'email' || current.channel === 'sms')
		) {
			// Judge the message as it will go out: the edit over what is stored.
			const blocked = blockingBroadcastProblems({
				channel: current.channel,
				subject: body.subject === undefined ? current.subject : body.subject,
				content: body.content ?? current.content,
				contentHtml:
					body.contentHtml === undefined
						? current.contentHtml
						: body.contentHtml,
				contentBlocks:
					body.contentBlocks === undefined
						? parseEmailBlocks(current.contentBlocks)
						: body.contentBlocks,
			})
			if (blocked.length > 0) {
				return c.json({ error: 'broadcast_blocked', problems: blocked }, 400)
			}
		}

		const result = await updateCampaign(db, campaignId, {
			name: body.name,
			audience: body.audience,
			loyalty: body.loyalty,
			subject: body.subject,
			content: body.content,
			contentBlocks:
				body.contentBlocks === undefined
					? undefined
					: body.contentBlocks
						? JSON.stringify(body.contentBlocks)
						: null,
			contentHtml: body.contentHtml,
			scheduledAt:
				body.scheduledAt === undefined
					? undefined
					: body.scheduledAt
						? new Date(body.scheduledAt)
						: null,
			sendNow: body.sendNow,
		})
		if (!result.ok) {
			return c.json({ error: result.error }, ACTION_STATUS[result.error])
		}
		if (result.value.status === 'Processing' && result.value.lease) {
			// The tick resumes it if this isolate stops mid-send.
			void dispatchBroadcast(orgId, campaignId, result.value.lease)
		}
		return c.json({
			success: true,
			campaignId,
			status: result.value.status,
		})
	} catch (error) {
		console.error('Error updating campaign:', error)
		return c.json({ error: 'Internal Server Error' }, 500)
	}
})

function safeJson(value: string): unknown {
	try {
		return JSON.parse(value)
	} catch {
		return null
	}
}

/** Stop a Draft or Scheduled broadcast before the tick claims it. */
operatorRoutes.post('/marketing/campaigns/:campaignId/cancel', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied
	try {
		const db = await getTenantDb(auth.orgId)
		const result = await cancelCampaign(db, c.req.param('campaignId'))
		return result.ok
			? c.json({ success: true, status: result.value.status })
			: c.json({ error: result.error }, ACTION_STATUS[result.error])
	} catch (error) {
		console.error('Error cancelling campaign:', error)
		return c.json({ error: 'Internal Server Error' }, 500)
	}
})

/** Delete a Draft or Cancelled broadcast. Needs the delete claim. */
operatorRoutes.delete('/marketing/campaigns/:campaignId', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}
	const denied = requireOperatorClaim(c, auth, 'canDelete')
	if (denied) return denied
	try {
		const db = await getTenantDb(auth.orgId)
		const result = await deleteCampaign(db, c.req.param('campaignId'))
		return result.ok
			? c.json({ success: true })
			: c.json({ error: result.error }, ACTION_STATUS[result.error])
	} catch (error) {
		console.error('Error deleting campaign:', error)
		return c.json({ error: 'Internal Server Error' }, 500)
	}
})

const retargetSchema = z.object({
	subject: z.string().trim().max(300).nullable().optional(),
})

/**
 * A new linked Draft that goes only to the people a finished email broadcast
 * reached who have not opened or clicked it (once, after 48 hours).
 */
operatorRoutes.post('/marketing/campaigns/:campaignId/retarget', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied
	// No body is fine; a body that is not valid JSON is not.
	const raw = await c.req.text()
	let json: unknown = {}
	if (raw.trim() !== '') {
		try {
			json = JSON.parse(raw)
		} catch {
			return c.json({ error: 'Invalid request body' }, 400)
		}
	}
	const parsed = retargetSchema.safeParse(json)
	if (!parsed.success) return c.json({ error: 'Invalid request body' }, 400)
	if (!isOciEngagementLoggingConfigured()) {
		return c.json({ error: 'retarget_no_open_data' }, 409)
	}
	try {
		const db = await getTenantDb(auth.orgId)
		const result = await retargetCampaign(db, c.req.param('campaignId'), {
			subject: parsed.data.subject,
		})
		return result.ok
			? c.json({ success: true, campaignId: result.value.campaignId })
			: c.json({ error: result.error }, ACTION_STATUS[result.error])
	} catch (error) {
		console.error('Error creating re-send:', error)
		return c.json({ error: 'Internal Server Error' }, 500)
	}
})

/** A new Draft with the same message and audience. */
operatorRoutes.post('/marketing/campaigns/:campaignId/duplicate', async (c) => {
	let auth
	try {
		auth = await authenticateOperator(c, undefined, 'marketing')
	} catch (response) {
		return response as Response
	}
	const denied = requireOperatorClaim(c, auth, 'canUpdate')
	if (denied) return denied
	try {
		const db = await getTenantDb(auth.orgId)
		const result = await duplicateCampaign(db, c.req.param('campaignId'))
		return result.ok
			? c.json({ success: true, campaignId: result.value.campaignId })
			: c.json({ error: result.error }, ACTION_STATUS[result.error])
	} catch (error) {
		console.error('Error duplicating campaign:', error)
		return c.json({ error: 'Internal Server Error' }, 500)
	}
})
