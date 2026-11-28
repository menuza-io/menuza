import { UNSTARTED_CALL_FLAG } from '@repo/common/order-calls'
import {
	ConfigFlag,
	db,
	eq,
	inArray,
	Organization,
	OrganizationLocation,
} from '@repo/database'
import { ENV } from 'varlock/env'
import { afterEach, describe, expect, it } from 'vitest'
import { setupTestOrgWithUser } from '#tests/test-utils.ts'
import { loader } from './orders.alert-settings.ts'

const flagIds: string[] = []

function get(orgId: string, token: string | null = ENV.INTERNAL_COMMAND_TOKEN) {
	return loader({
		request: new Request(
			`http://localhost:3001/resources/orders/alert-settings?orgId=${orgId}`,
			{ headers: token ? { Authorization: `Bearer ${token}` } : {} },
		),
		params: {},
		context: {},
	} as never)
}

async function setup(options: {
	flag: boolean
	setting: Record<string, unknown> | null
	phone?: string | null
	region?: 'us' | 'ksa'
}) {
	const { organization } = await setupTestOrgWithUser('admin')
	await db
		.update(Organization)
		.set({ dataRegion: options.region ?? 'us', hasProvisionedDb: true })
		.where(eq(Organization.id, organization.id))
	await db.insert(OrganizationLocation).values({
		organizationId: organization.id,
		name: 'Main',
		slug: `main-${crypto.randomUUID().slice(0, 8)}`,
		phone: options.phone === undefined ? '+14155550100' : options.phone,
		timezone: 'America/New_York',
		isActive: true,
		isDefault: true,
		unstartedOrderCall: options.setting
			? JSON.stringify(options.setting)
			: null,
	})
	if (options.flag) {
		const [row] = await db
			.insert(ConfigFlag)
			.values({
				key: UNSTARTED_CALL_FLAG,
				value: true,
				level: 'organization',
				organizationId: organization.id,
			})
			.returning({ id: ConfigFlag.id })
		flagIds.push(row!.id)
	}
	return organization
}

const ON = { enabled: true, phone: null, waitMinutes: 7 }

describe('GET /resources/orders/alert-settings, unstarted-order call (#258)', () => {
	afterEach(async () => {
		delete process.env.ORDER_UNSTARTED_CALL_ENABLED
		if (flagIds.length) {
			await db
				.delete(ConfigFlag)
				.where(inArray(ConfigFlag.id, flagIds.splice(0)))
		}
	})

	it('needs the internal token', async () => {
		const org = await setup({ flag: true, setting: ON })
		expect((await get(org.id, null)).status).toBe(401)
	})

	it('lists the wait for a location with the call on and a number to ring', async () => {
		const org = await setup({ flag: true, setting: ON })
		const body = (await (await get(org.id)).json()) as {
			locations: Array<{ unstartedCall: unknown }>
		}
		expect(body.locations).toHaveLength(1)
		expect(body.locations[0]!.unstartedCall).toEqual({ waitMinutes: 7 })
	})

	it.each([
		['the flag is off', { flag: false, setting: ON }],
		['the setting is off', { flag: true, setting: { ...ON, enabled: false } }],
		['there is no number to ring', { flag: true, setting: ON, phone: null }],
		[
			'the organization is in the KSA',
			{ flag: true, setting: ON, region: 'ksa' as const },
		],
	])('lists nothing when %s', async (_name, options) => {
		const org = await setup(options)
		const body = (await (await get(org.id)).json()) as {
			locations: Array<{ unstartedCall: unknown }>
		}
		for (const location of body.locations) {
			expect(location.unstartedCall).toBeNull()
		}
	})

	it('lists nothing while the kill switch is off', async () => {
		const org = await setup({ flag: true, setting: ON })
		process.env.ORDER_UNSTARTED_CALL_ENABLED = 'false'
		const body = (await (await get(org.id)).json()) as {
			locations: Array<{ unstartedCall: unknown }>
		}
		for (const location of body.locations) {
			expect(location.unstartedCall).toBeNull()
		}
	})
})
