import { ENV } from 'varlock/env'
import { describe, expect, it } from 'vitest'
import { action } from './jobs.report-schedules.ts'
import { action as linkCheck } from './report-link-check.ts'

function run(
	fn: typeof action,
	path: string,
	init: { method?: string; authorized?: boolean; body?: unknown } = {},
) {
	const url = new URL(`http://localhost:3001${path}`)
	return fn({
		request: new Request(url, {
			method: init.method ?? 'POST',
			headers: {
				...(init.authorized === false
					? {}
					: { Authorization: `Bearer ${ENV.INTERNAL_COMMAND_TOKEN}` }),
				'Content-Type': 'application/json',
			},
			body: init.body === undefined ? undefined : JSON.stringify(init.body),
		}),
		params: {},
		context: undefined,
	} as never) as Promise<Response>
}

async function status(run: () => Promise<unknown>) {
	try {
		const result = await run()
		return result instanceof Response ? result.status : 200
	} catch (error) {
		if (error instanceof Response) return error.status
		throw error
	}
}

describe('jobs.report-schedules', () => {
	it('is POST only and needs the internal command token', async () => {
		expect(
			(await run(action, '/resources/jobs/report-schedules', { method: 'GET' }))
				.status,
		).toBe(405)
		expect(
			await status(() =>
				run(action, '/resources/jobs/report-schedules', { authorized: false }),
			),
		).toBe(401)
	})

	it('answers counts only', async () => {
		const response = await run(action, '/resources/jobs/report-schedules')
		expect(response.status).toBe(200)
		const body = (await response.json()) as Record<string, unknown>
		expect(body.success).toBe(true)
		expect(Object.keys(body.schedules as object).sort()).toEqual([
			'checked',
			'due',
			'failed',
			'paused',
			'retried',
			'sent',
			'skipped',
		])
	})
})

describe('report-link-check', () => {
	it('needs the internal command token and a strict three-id body', async () => {
		const path = '/resources/report-link-check'
		expect(
			await status(() => run(linkCheck, path, { authorized: false })),
		).toBe(401)
		expect(
			(await run(linkCheck, path, { body: { orgId: 'o', scheduleId: 's' } }))
				.status,
		).toBe(400)
		expect(
			(
				await run(linkCheck, path, {
					body: { orgId: 'o', scheduleId: 's', userId: 'u', extra: 1 },
				})
			).status,
		).toBe(400)
		const response = await run(linkCheck, path, {
			body: { orgId: 'o', scheduleId: 's', userId: 'u' },
		})
		expect(response.status).toBe(200)
		expect(await response.json()).toEqual({ active: false })
		expect(response.headers.get('Cache-Control')).toContain('no-store')
	})
})
