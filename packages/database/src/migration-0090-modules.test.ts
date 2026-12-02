import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Client, createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * Migration 0090 (#127, #128) gives every organization the module switches it
 * has today, so nothing changes for anyone on deploy, and adds the system flag
 * `billing.per_location` switched off.
 */

const drizzleDir = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	'../drizzle',
)

type Journal = { entries: Array<{ idx: number; tag: string }> }

function migrationsUpTo(tempDir: string, lastTag: string) {
	const folder = path.join(tempDir, 'drizzle-partial')
	fs.cpSync(drizzleDir, folder, { recursive: true })
	const journalPath = path.join(folder, 'meta/_journal.json')
	const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as Journal
	const last = journal.entries.findIndex((entry) => entry.tag === lastTag)
	expect(last).toBeGreaterThan(-1)
	journal.entries = journal.entries.slice(0, last + 1)
	fs.writeFileSync(journalPath, JSON.stringify(journal))
	return folder
}

describe('migration 0090 (plans and modules)', () => {
	let tempDir: string
	let client: Client

	beforeEach(async () => {
		tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'database-0090-'))
		client = createClient({ url: `file:${path.join(tempDir, 'test.db')}` })
		await migrate(drizzle(client), {
			migrationsFolder: migrationsUpTo(tempDir, '0089_app_version_policy'),
		})
		await client.executeMultiple(`
			INSERT INTO Organization (id, name, slug, createdAt, updatedAt) VALUES
				('own', 'Own flags', 'own', 1, 1),
				('system', 'Gets the system flag', 'system', 1, 1),
				('blocked', 'System on, org off', 'blocked', 1, 1),
				('plain', 'No flags', 'plain', 1, 1);
			INSERT INTO ConfigFlag (id, key, value, level, organizationId, createdAt, updatedAt) VALUES
				('f1', 'reservations.enabled', 'true', 'organization', 'own', 1, 1),
				('f2', 'reservations.online', 'true', 'organization', 'own', 1, 1),
				('f3', 'loyalty.enabled', 'false', 'organization', 'own', 1, 1),
				('f4', 'inventory.enabled', 'false', 'organization', 'blocked', 1, 1),
				('f5', 'unrelated.flag', 'true', 'organization', 'own', 1, 1);
			DELETE FROM ConfigFlag WHERE level = 'system' AND key IN ('discounts.enabled', 'inventory.enabled', 'staffing.enabled');
			INSERT INTO ConfigFlag (id, key, value, level, createdAt, updatedAt) VALUES
				('s1', 'discounts.enabled', 'true', 'system', 1, 1),
				('s2', 'inventory.enabled', 'true', 'system', 1, 1),
				('s3', 'staffing.enabled', 'false', 'system', 1, 1);
		`)
		await migrate(drizzle(client), { migrationsFolder: drizzleDir })
	})

	afterEach(() => {
		client.close()
		fs.rmSync(tempDir, { recursive: true, force: true })
	})

	async function modules() {
		const rows = (
			await client.execute(
				'SELECT organizationId, module, enabled FROM OrganizationModule ORDER BY organizationId, module',
			)
		).rows.map((row) => ({ ...row }))
		return rows
	}

	it('starts every module an organization has today as switched on', async () => {
		expect(await modules()).toEqual([
			{ organizationId: 'blocked', module: 'discounts.enabled', enabled: 1 },
			{ organizationId: 'own', module: 'discounts.enabled', enabled: 1 },
			{ organizationId: 'own', module: 'inventory.enabled', enabled: 1 },
			{ organizationId: 'own', module: 'reservations.enabled', enabled: 1 },
			{ organizationId: 'own', module: 'reservations.online', enabled: 1 },
			{ organizationId: 'plain', module: 'discounts.enabled', enabled: 1 },
			{ organizationId: 'plain', module: 'inventory.enabled', enabled: 1 },
			{ organizationId: 'system', module: 'discounts.enabled', enabled: 1 },
			{ organizationId: 'system', module: 'inventory.enabled', enabled: 1 },
		])
	})

	it('gives nothing to a module that is off, switched off for the organization or unrelated', async () => {
		const keys = (await modules()).map(
			(row) => `${row.organizationId}:${row.module}`,
		)
		expect(keys).not.toContain('own:loyalty.enabled')
		expect(keys).not.toContain('blocked:inventory.enabled')
		expect(keys).not.toContain('own:unrelated.flag')
		expect(keys.some((key) => key.endsWith('staffing.enabled'))).toBe(false)
	})

	it('leaves the Admin flag rows exactly as they were', async () => {
		const flags = (
			await client.execute(
				"SELECT id, key, value, level FROM ConfigFlag WHERE id IN ('f1','f3','s1','s3') ORDER BY id",
			)
		).rows.map((row) => ({ ...row }))
		expect(flags).toEqual([
			{
				id: 'f1',
				key: 'reservations.enabled',
				value: 'true',
				level: 'organization',
			},
			{
				id: 'f3',
				key: 'loyalty.enabled',
				value: 'false',
				level: 'organization',
			},
			{ id: 's1', key: 'discounts.enabled', value: 'true', level: 'system' },
			{ id: 's3', key: 'staffing.enabled', value: 'false', level: 'system' },
		])
	})

	it('adds the per-location billing system flag switched off', async () => {
		const rows = (
			await client.execute(
				"SELECT value, level FROM ConfigFlag WHERE key = 'billing.per_location'",
			)
		).rows.map((row) => ({ ...row }))
		expect(rows).toEqual([{ value: 'false', level: 'system' }])
	})

	it('defaults existing organizations to seat billing and no season pause', async () => {
		const org = (
			await client.execute(
				"SELECT billingModel, planModules FROM Organization WHERE id = 'plain'",
			)
		).rows[0]
		expect({ ...org }).toEqual({ billingModel: 'seat', planModules: null })
	})
})
