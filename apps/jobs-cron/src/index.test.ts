/// <reference types="node" />
// The canonical marker list lives in @repo/security, which reads `process.env`.

import { INSECURE_SECRET_MARKERS as CANONICAL_MARKERS } from '@repo/security/insecure-secret'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import worker, { INSECURE_SECRET_MARKERS, JOB_ROUTES } from './index'
import type { Env } from './index'

describe('placeholder markers', () => {
	it('match the canonical list in @repo/security', () => {
		expect([...INSECURE_SECRET_MARKERS].sort()).toEqual(
			[...CANONICAL_MARKERS].sort(),
		)
	})
})

describe('Jobs-Cron Worker Endpoints', () => {
	const mockInternalToken = 'test-internal-command-token-12345'
	let mockStorageWorkflowCreate: any
	let mockJourneyWorkflowCreate: any
	let mockJourneyWorkflowGet: any
	let mockSocialWorkflowCreate: any
	let mockWebsiteWorkflowCreate: any
	let mockMenuScheduleWorkflowCreate: any
	let mockMenuImportWorkflowCreate: any
	let mockCalendarSyncWorkflowCreate: any
	let mockHeroVideoWorkflowCreate: any
	let mockPhotoQualityWorkflowCreate: any
	let mockMediaRestyleWorkflowCreate: any
	let mockOperatorAlertsWorkflowCreate: any
	let mockMenuSyncWorkflowCreate: any
	let env: Env

	beforeEach(() => {
		mockStorageWorkflowCreate = vi
			.fn()
			.mockResolvedValue({ id: 'storage-migration-123' })
		mockJourneyWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) =>
				Promise.resolve({ id: id || 'journey-run-abc' }),
			)
		mockJourneyWorkflowGet = vi.fn().mockImplementation((id: string) => ({
			id,
			status: vi.fn().mockResolvedValue({ status: 'running', currentStep: 2 }),
			terminate: vi.fn().mockResolvedValue(undefined),
		}))

		mockSocialWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))
		mockWebsiteWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))
		mockMenuScheduleWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))
		mockMenuImportWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))
		mockCalendarSyncWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))
		mockHeroVideoWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))

		mockPhotoQualityWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))
		mockMediaRestyleWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))
		mockOperatorAlertsWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))
		mockMenuSyncWorkflowCreate = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))

		env = {
			APP_BASE_URL: 'https://app.example.com',
			INTERNAL_COMMAND_TOKEN: mockInternalToken,
			TENANT_API_URL: 'http://localhost:3007',
			TENANT_API_URL_KSA: 'http://localhost:3009',
			STORAGE_MIGRATION_WORKFLOW: {
				create: mockStorageWorkflowCreate,
				get: vi.fn(),
			} as any,
			MARKETING_JOURNEY_WORKFLOW: {
				create: mockJourneyWorkflowCreate,
				get: mockJourneyWorkflowGet,
			} as any,
			SOCIAL_POST_WORKFLOW: {
				create: mockSocialWorkflowCreate,
				get: vi.fn(),
			} as any,
			WEBSITE_PUBLISH_WORKFLOW: {
				create: mockWebsiteWorkflowCreate,
				get: vi.fn(),
			} as any,
			WEBSITE_IMPORT_WORKFLOW: {
				create: vi.fn().mockImplementation(({ id }) => Promise.resolve({ id })),
				get: vi.fn(),
			} as any,
			MENU_SCHEDULE_WORKFLOW: {
				create: mockMenuScheduleWorkflowCreate,
				get: vi.fn(),
			} as any,
			MENU_IMPORT_WORKFLOW: {
				create: mockMenuImportWorkflowCreate,
				get: vi.fn(),
			} as any,
			CALENDAR_SYNC_WORKFLOW: {
				create: mockCalendarSyncWorkflowCreate,
				get: vi.fn(),
			} as any,
			OCCASION_SCHEDULE_WORKFLOW: { create: vi.fn(), get: vi.fn() } as any,
			HERO_VIDEO_WORKFLOW: {
				create: mockHeroVideoWorkflowCreate,
				get: vi.fn(),
			} as any,
			PHOTO_QUALITY_WORKFLOW: {
				create: mockPhotoQualityWorkflowCreate,
				get: vi.fn(),
			} as any,
			MEDIA_RESTYLE_WORKFLOW: {
				create: mockMediaRestyleWorkflowCreate,
				get: vi.fn(),
			} as any,
			OPERATOR_ALERTS_WORKFLOW: {
				create: mockOperatorAlertsWorkflowCreate,
				get: vi.fn(),
			} as any,
			MENU_SYNC_WORKFLOW: {
				create: mockMenuSyncWorkflowCreate,
				get: vi.fn(),
			} as any,
		}
	})

	describe('POST /workflows/website-publish/start (#180)', () => {
		const start = (body: unknown, token = mockInternalToken) =>
			worker.fetch(
				new Request('http://localhost/workflows/website-publish/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)
		const runAt = '2026-11-01T09:00:00.000Z'

		it('rejects a caller without the internal token', async () => {
			expect(
				(await start({ scheduleId: 'abcdefgh1234', runAt }, 'wrong')).status,
			).toBe(401)
			expect(mockWebsiteWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per schedule and time, carrying ids and a time only', async () => {
			const res = await start({ scheduleId: 'abcdefgh1234', runAt })
			expect(res.status).toBe(200)
			expect(mockWebsiteWorkflowCreate).toHaveBeenCalledWith({
				id: `website-abcdefgh1234-${Date.parse(runAt)}`,
				params: { scheduleId: 'abcdefgh1234', runAt },
			})
		})

		it('treats an instance that already exists as started', async () => {
			mockWebsiteWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			expect((await start({ scheduleId: 'abcdefgh1234', runAt })).status).toBe(
				200,
			)
		})

		it('refuses a malformed id or time, or one further ahead than a workflow can sleep', async () => {
			expect((await start({ scheduleId: '../x', runAt: 'soon' })).status).toBe(
				400,
			)
			const far = new Date(Date.now() + 366 * 24 * 60 * 60_000).toISOString()
			expect(
				(await start({ scheduleId: 'abcdefgh1234', runAt: far })).status,
			).toBe(400)
			expect(mockWebsiteWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/menu-schedule/start (#149)', () => {
		const start = (body: unknown, token = mockInternalToken) =>
			worker.fetch(
				new Request('http://localhost/workflows/menu-schedule/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)
		const runAt = '2026-11-01T09:00:00.000Z'

		it('rejects a caller without the internal token', async () => {
			expect(
				(await start({ scheduleId: 'abcdefgh1234', runAt }, 'wrong')).status,
			).toBe(401)
			expect(mockMenuScheduleWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per schedule and time, carrying ids and a time only', async () => {
			const res = await start({ scheduleId: 'abcdefgh1234', runAt })
			expect(res.status).toBe(200)
			expect(mockMenuScheduleWorkflowCreate).toHaveBeenCalledWith({
				id: `menu-abcdefgh1234-${Date.parse(runAt)}`,
				params: { scheduleId: 'abcdefgh1234', runAt },
			})
		})

		it('treats an instance that already exists as started', async () => {
			mockMenuScheduleWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			expect((await start({ scheduleId: 'abcdefgh1234', runAt })).status).toBe(
				200,
			)
		})

		it('refuses a malformed id or time, or one further ahead than 90 days', async () => {
			expect((await start({ scheduleId: '../x', runAt: 'soon' })).status).toBe(
				400,
			)
			const far = new Date(Date.now() + 91 * 24 * 60 * 60_000).toISOString()
			expect(
				(await start({ scheduleId: 'abcdefgh1234', runAt: far })).status,
			).toBe(400)
			expect(mockMenuScheduleWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/operator-alerts/start (#366)', () => {
		const start = (body: unknown, token = mockInternalToken) =>
			worker.fetch(
				new Request('http://localhost/workflows/operator-alerts/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)
		const runAt = '2026-11-01T07:00:00.000Z'

		it('rejects a caller without the internal token', async () => {
			mockOperatorAlertsWorkflowCreate.mockClear()
			expect((await start({ runAt }, 'wrong')).status).toBe(401)
			expect(mockOperatorAlertsWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per quiet-hours end, carrying a time only', async () => {
			mockOperatorAlertsWorkflowCreate.mockClear()
			const res = await start({ runAt })
			expect(res.status).toBe(200)
			expect(mockOperatorAlertsWorkflowCreate).toHaveBeenCalledWith({
				id: `operator-alerts-${Math.floor(Date.parse(runAt) / 60_000)}`,
				params: { runAt },
			})
		})

		it('treats an instance that already exists as started', async () => {
			mockOperatorAlertsWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			expect((await start({ runAt })).status).toBe(200)
		})

		it('refuses a missing or far-off time', async () => {
			mockOperatorAlertsWorkflowCreate.mockClear()
			expect((await start({ runAt: 'soon' })).status).toBe(400)
			const far = new Date(Date.now() + 10 * 24 * 60 * 60_000).toISOString()
			expect((await start({ runAt: far })).status).toBe(400)
			expect(mockOperatorAlertsWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/menu-sync/start (#74)', () => {
		const start = (body: unknown, token = mockInternalToken) =>
			worker.fetch(
				new Request('http://localhost/workflows/menu-sync/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)

		it('rejects a caller without the internal token', async () => {
			const runAt = new Date(Date.now() + 60_000).toISOString()
			mockMenuSyncWorkflowCreate.mockClear()
			expect((await start({ runAt }, 'wrong')).status).toBe(401)
			expect(mockMenuSyncWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per 15-second bucket, carrying a timestamp only', async () => {
			const runAt = new Date(Date.now() + 60_000).toISOString()
			mockMenuSyncWorkflowCreate.mockClear()
			const res = await start({ runAt })
			expect(res.status).toBe(200)
			expect(mockMenuSyncWorkflowCreate).toHaveBeenCalledWith({
				id: `menu-sync-${Math.floor(Date.parse(runAt) / 15_000)}`,
				params: { runAt },
			})
		})

		it('treats an instance that already exists as started', async () => {
			const runAt = new Date(Date.now() + 60_000).toISOString()
			mockMenuSyncWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			expect((await start({ runAt })).status).toBe(200)
		})

		it('refuses a missing or far-off time', async () => {
			mockMenuSyncWorkflowCreate.mockClear()
			expect((await start({ runAt: 'invalid' })).status).toBe(400)
			const far = new Date(Date.now() + 10 * 24 * 60 * 60_000).toISOString()
			expect((await start({ runAt: far })).status).toBe(400)
			expect(mockMenuSyncWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/occasion-schedule/start (#152)', () => {
		const create = vi
			.fn()
			.mockImplementation(({ id }) => Promise.resolve({ id }))
		const start = (body: unknown, token = mockInternalToken) =>
			worker.fetch(
				new Request('http://localhost/workflows/occasion-schedule/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				{
					...env,
					OCCASION_SCHEDULE_WORKFLOW: { create, get: vi.fn() } as any,
				},
			)
		const runAt = new Date(Date.now() + 6 * 3_600_000).toISOString()

		it('rejects a caller without the internal token', async () => {
			create.mockClear()
			expect((await start({ runAt }, 'wrong')).status).toBe(401)
			expect(create).not.toHaveBeenCalled()
		})

		it('starts one instance per wake-up instant, carrying a time only', async () => {
			create.mockClear()
			const res = await start({ runAt })
			expect(res.status).toBe(200)
			expect(create).toHaveBeenCalledWith({
				id: `occasions-${Date.parse(runAt)}`,
				params: { runAt },
			})
		})

		it('treats an instance that already exists as started', async () => {
			create.mockRejectedValueOnce(new Error('instance.already_exists'))
			expect((await start({ runAt })).status).toBe(200)
		})

		it('refuses a missing or malformed time, or one more than two days ahead', async () => {
			create.mockClear()
			expect((await start({})).status).toBe(400)
			expect((await start({ runAt: 'soon' })).status).toBe(400)
			const far = new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString()
			expect((await start({ runAt: far })).status).toBe(400)
			expect(create).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/hero-video/start (#301)', () => {
		const start = (body: unknown, token = mockInternalToken) =>
			worker.fetch(
				new Request('http://localhost/workflows/hero-video/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)

		it('rejects a caller without the internal token', async () => {
			expect(
				(await start({ generationId: 'abcdefgh1234' }, 'wrong')).status,
			).toBe(401)
			expect(mockHeroVideoWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per request, carrying the id only', async () => {
			const res = await start({ generationId: 'abcdefgh1234' })
			expect(res.status).toBe(200)
			expect(mockHeroVideoWorkflowCreate).toHaveBeenCalledWith({
				id: 'hero-video-abcdefgh1234',
				params: { generationId: 'abcdefgh1234' },
			})
		})

		it('treats an instance that already exists as started', async () => {
			mockHeroVideoWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			expect((await start({ generationId: 'abcdefgh1234' })).status).toBe(200)
		})

		it('refuses a malformed id', async () => {
			expect((await start({ generationId: '../x' })).status).toBe(400)
			expect(mockHeroVideoWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/photo-quality/start (#145)', () => {
		const start = (
			body: unknown,
			token = mockInternalToken,
			path = '/workflows/photo-quality/start',
		) =>
			worker.fetch(
				new Request(`http://localhost${path}`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)

		afterEach(() => vi.useRealTimers())

		it('rejects a caller without the internal token', async () => {
			expect(
				(await start({ organizationId: 'org_abcdef-123' }, 'wrong')).status,
			).toBe(401)
			expect(mockPhotoQualityWorkflowCreate).not.toHaveBeenCalled()
		})

		it('rejects a request with no Authorization header', async () => {
			const res = await worker.fetch(
				new Request('http://localhost/workflows/photo-quality/start', {
					method: 'POST',
					body: JSON.stringify({ organizationId: 'org_abcdef-123' }),
				}),
				env,
			)
			expect(res.status).toBe(401)
			expect(mockPhotoQualityWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per id and 10-minute window, carrying the id only', async () => {
			vi.useFakeTimers({ toFake: ['Date'] })
			vi.setSystemTime(new Date('2026-11-21T10:03:00.000Z'))
			const bucket = Math.floor(Date.now() / 600_000)
			const res = await start({
				organizationId: 'org_abcdef-123',
				extra: 'ignored',
			})
			expect(res.status).toBe(200)
			expect(mockPhotoQualityWorkflowCreate).toHaveBeenCalledWith({
				id: `photo-quality-org_abcdef-123-${bucket}`,
				params: { organizationId: 'org_abcdef-123' },
			})
			expect(await res.json()).toEqual({
				success: true,
				instanceId: `photo-quality-org_abcdef-123-${bucket}`,
			})
		})

		it('answers under the /api alias too', async () => {
			const res = await start(
				{ organizationId: 'org_abcdef-123' },
				mockInternalToken,
				'/api/workflows/photo-quality/start',
			)
			expect(res.status).toBe(200)
			expect(mockPhotoQualityWorkflowCreate).toHaveBeenCalledTimes(1)
		})

		it('treats an instance that already exists as started', async () => {
			mockPhotoQualityWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			const res = await start({ organizationId: 'org_abcdef-123' })
			expect(res.status).toBe(200)
			expect((await res.json()) as { success: boolean }).toMatchObject({
				success: true,
			})
		})

		it('reports any other start failure', async () => {
			mockPhotoQualityWorkflowCreate.mockRejectedValueOnce(new Error('boom'))
			expect((await start({ organizationId: 'org_abcdef-123' })).status).toBe(
				500,
			)
		})

		it.each(['../x', 'short', 'a'.repeat(65), 'has space 123', '', 42, null])(
			'refuses a malformed id (%s)',
			async (bad) => {
				expect((await start({ organizationId: bad })).status).toBe(400)
				expect(mockPhotoQualityWorkflowCreate).not.toHaveBeenCalled()
			},
		)

		it('refuses a body with no id', async () => {
			expect((await start({})).status).toBe(400)
			expect(mockPhotoQualityWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/media-restyle/start (#146)', () => {
		const start = (
			body: unknown,
			token = mockInternalToken,
			path = '/workflows/media-restyle/start',
		) =>
			worker.fetch(
				new Request(`http://localhost${path}`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)

		afterEach(() => vi.useRealTimers())

		it('rejects a caller without the internal token', async () => {
			expect((await start({ runId: 'run_abcdef-123' }, 'wrong')).status).toBe(
				401,
			)
			expect(mockMediaRestyleWorkflowCreate).not.toHaveBeenCalled()
		})

		it('rejects a request with no Authorization header', async () => {
			const res = await worker.fetch(
				new Request('http://localhost/workflows/media-restyle/start', {
					method: 'POST',
					body: JSON.stringify({ runId: 'run_abcdef-123' }),
				}),
				env,
			)
			expect(res.status).toBe(401)
			expect(mockMediaRestyleWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per id and 10-minute window, carrying the id only', async () => {
			vi.useFakeTimers({ toFake: ['Date'] })
			vi.setSystemTime(new Date('2026-11-21T10:03:00.000Z'))
			const bucket = Math.floor(Date.now() / 600_000)
			const res = await start({ runId: 'run_abcdef-123', extra: 'ignored' })
			expect(res.status).toBe(200)
			expect(mockMediaRestyleWorkflowCreate).toHaveBeenCalledWith({
				id: `media-restyle-run_abcdef-123-${bucket}`,
				params: { runId: 'run_abcdef-123' },
			})
			expect(await res.json()).toEqual({
				success: true,
				instanceId: `media-restyle-run_abcdef-123-${bucket}`,
			})
		})

		it('answers under the /api alias too', async () => {
			const res = await start(
				{ runId: 'run_abcdef-123' },
				mockInternalToken,
				'/api/workflows/media-restyle/start',
			)
			expect(res.status).toBe(200)
			expect(mockMediaRestyleWorkflowCreate).toHaveBeenCalledTimes(1)
		})

		it('treats an instance that already exists as started', async () => {
			mockMediaRestyleWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			const res = await start({ runId: 'run_abcdef-123' })
			expect(res.status).toBe(200)
			expect((await res.json()) as { success: boolean }).toMatchObject({
				success: true,
			})
		})

		it('reports any other start failure', async () => {
			mockMediaRestyleWorkflowCreate.mockRejectedValueOnce(new Error('boom'))
			expect((await start({ runId: 'run_abcdef-123' })).status).toBe(500)
		})

		it.each(['../x', 'short', 'a'.repeat(65), 'has space 123', '', 42, null])(
			'refuses a malformed id (%s)',
			async (bad) => {
				expect((await start({ runId: bad })).status).toBe(400)
				expect(mockMediaRestyleWorkflowCreate).not.toHaveBeenCalled()
			},
		)

		it('refuses a body with no id', async () => {
			expect((await start({})).status).toBe(400)
			expect(mockMediaRestyleWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/calendar-sync/start (#319)', () => {
		const start = (body: unknown, token = mockInternalToken) =>
			worker.fetch(
				new Request('http://localhost/workflows/calendar-sync/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)
		const runAt = new Date(Date.now() + 6 * 3_600_000).toISOString()

		it('rejects a caller without the internal token', async () => {
			expect(
				(await start({ sourceId: 'abcdefgh1234', runAt }, 'wrong')).status,
			).toBe(401)
			expect(mockCalendarSyncWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per source and time, carrying an id and a time only', async () => {
			const res = await start({ sourceId: 'abcdefgh1234', runAt })
			expect(res.status).toBe(200)
			expect(mockCalendarSyncWorkflowCreate).toHaveBeenCalledWith({
				id: `calendar-abcdefgh1234-${Date.parse(runAt)}`,
				params: { sourceId: 'abcdefgh1234', runAt },
			})
		})

		it('treats an instance that already exists as started', async () => {
			mockCalendarSyncWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			expect((await start({ sourceId: 'abcdefgh1234', runAt })).status).toBe(
				200,
			)
		})

		it('refuses a malformed id or time, or one more than a month ahead', async () => {
			expect((await start({ sourceId: '../x', runAt: 'soon' })).status).toBe(
				400,
			)
			const far = new Date(Date.now() + 31 * 24 * 60 * 60_000).toISOString()
			expect(
				(await start({ sourceId: 'abcdefgh1234', runAt: far })).status,
			).toBe(400)
			expect(mockCalendarSyncWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/menu-import/start (#73)', () => {
		const start = (body: unknown, token = mockInternalToken) =>
			worker.fetch(
				new Request('http://localhost/workflows/menu-import/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)

		it('rejects a caller without the internal token', async () => {
			expect((await start({ importId: 'import123456' }, 'wrong')).status).toBe(
				401,
			)
			expect(mockMenuImportWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per importId and treats already_exists as started', async () => {
			const res = await start({ importId: 'import123456' })
			expect(res.status).toBe(200)
			expect(mockMenuImportWorkflowCreate).toHaveBeenCalledWith({
				id: 'menu-import-import123456',
				params: { importId: 'import123456' },
			})

			mockMenuImportWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			expect((await start({ importId: 'import123456' })).status).toBe(200)
		})

		it('refuses a malformed importId', async () => {
			expect((await start({ importId: '../bad' })).status).toBe(400)
			expect(mockMenuImportWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('POST /workflows/social-post/start', () => {
		const start = (body: unknown, token = mockInternalToken) =>
			worker.fetch(
				new Request('http://localhost/workflows/social-post/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)

		it('rejects a caller without the internal token', async () => {
			const res = await start(
				{ postId: 'abcdefgh1234', runAt: '2026-11-01T09:00:00.000Z' },
				'wrong-token',
			)
			expect(res.status).toBe(401)
			expect(mockSocialWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts one instance per post and time', async () => {
			const res = await start({
				postId: 'abcdefgh1234',
				runAt: '2026-11-01T09:00:00.000Z',
			})
			expect(res.status).toBe(200)
			expect(mockSocialWorkflowCreate).toHaveBeenCalledWith({
				id: `social-abcdefgh1234-${Date.parse('2026-11-01T09:00:00.000Z')}`,
				params: { postId: 'abcdefgh1234', runAt: '2026-11-01T09:00:00.000Z' },
			})
		})

		it('treats an instance that already exists as started', async () => {
			mockSocialWorkflowCreate.mockRejectedValueOnce(
				new Error('instance.already_exists'),
			)
			const res = await start({
				postId: 'abcdefgh1234',
				runAt: '2026-11-01T09:00:00.000Z',
			})
			expect(res.status).toBe(200)
		})

		it('refuses a time further ahead than a workflow can sleep', async () => {
			const runAt = new Date(Date.now() + 366 * 24 * 60 * 60_000).toISOString()
			expect((await start({ postId: 'abcdefgh1234', runAt })).status).toBe(400)
			expect(mockSocialWorkflowCreate).not.toHaveBeenCalled()
		})

		it('starts a post that is already due, so it publishes at once', async () => {
			const runAt = new Date(Date.now() - 60_000).toISOString()
			expect((await start({ postId: 'abcdefgh1234', runAt })).status).toBe(200)
			expect(mockSocialWorkflowCreate).toHaveBeenCalledTimes(1)
		})

		it('refuses a malformed post id or time', async () => {
			expect((await start({ postId: '../x', runAt: 'soon' })).status).toBe(400)
			expect(mockSocialWorkflowCreate).not.toHaveBeenCalled()
		})
	})

	describe('Authentication Guard', () => {
		it('rejects unauthenticated requests with 401', async () => {
			const req = new Request(
				'http://localhost/api/workflows/marketing-journey/start',
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({}),
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(401)
		})

		it('rejects requests with invalid bearer token with 401', async () => {
			const req = new Request(
				'http://localhost/api/workflows/marketing-journey/start',
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: 'Bearer invalid-token',
					},
					body: JSON.stringify({}),
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(401)
		})
	})

	describe('internal token and tenant URL hardening', () => {
		const PLACEHOLDER = 'dev-internal-command-token-do-not-use-in-prod'
		const startJourney = (token: string, body: Record<string, unknown>) =>
			worker.fetch(
				new Request('http://localhost/api/workflows/marketing-journey/start', {
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify(body),
				}),
				env,
			)
		const journey = {
			orgId: 'org_1',
			journeyId: 'j_1',
			customerId: 'c_1',
			graph: { nodes: [], edges: [] },
		}

		it('rejects "Bearer undefined" when the secret is unset', async () => {
			env.INTERNAL_COMMAND_TOKEN = undefined as any
			expect((await startJourney('undefined', journey)).status).toBe(401)
		})

		it('rejects a token shorter than 16 characters', async () => {
			env.INTERNAL_COMMAND_TOKEN = 'short'
			expect((await startJourney('short', journey)).status).toBe(401)
		})

		it('rejects the published placeholder token on a deployed Worker', async () => {
			env.INTERNAL_COMMAND_TOKEN = PLACEHOLDER
			expect((await startJourney(PLACEHOLDER, journey)).status).toBe(401)
		})

		it.each([
			'changeme-changeme-changeme',
			'super-duper-secret-token-value',
			'super-duper-s3cret-token-value',
			'super-duper-s3cr3t-token-value',
			'test-session-secret-0123456789',
		])(
			'rejects the published placeholder %s on a deployed Worker',
			async (token) => {
				env.INTERNAL_COMMAND_TOKEN = token
				expect((await startJourney(token, journey)).status).toBe(401)
			},
		)

		it('still accepts the documented dev token when the App is local', async () => {
			env.INTERNAL_COMMAND_TOKEN = PLACEHOLDER
			env.APP_BASE_URL = 'http://localhost:3001'
			expect((await startJourney(PLACEHOLDER, journey)).status).toBe(200)
		})

		it('refuses a tenantApiUrl that is not a configured node', async () => {
			const res = await startJourney(mockInternalToken, {
				...journey,
				tenantApiUrl: 'https://attacker.example',
			})
			expect(res.status).toBe(400)
			expect(mockJourneyWorkflowCreate).not.toHaveBeenCalled()
		})

		it('accepts a loopback tenantApiUrl only for a local App with no regional URLs', async () => {
			env.TENANT_API_URL = undefined
			env.TENANT_API_URL_KSA = undefined
			env.APP_BASE_URL = 'http://localhost:3001'
			const local = await startJourney(mockInternalToken, {
				...journey,
				tenantApiUrl: 'http://localhost:3007',
			})
			expect(local.status).toBe(200)

			env.APP_BASE_URL = 'https://app.example.com'
			const deployed = await startJourney(mockInternalToken, {
				...journey,
				tenantApiUrl: 'http://localhost:3007',
			})
			expect(deployed.status).toBe(400)
		})
	})

	describe('POST /api/workflows/marketing-journey/start & /workflows/marketing-journey/start', () => {
		const validPayload = {
			orgId: 'org_test_123',
			journeyId: 'jny_abc_456',
			runId: 'run_xyz_789',
			customerId: 'cust_999',
			tenantApiUrl: 'http://localhost:3007',
			triggerEvent: 'phone_verified',
			graph: {
				nodes: [
					{
						id: 'node_trigger',
						type: 'trigger',
						data: { triggerType: 'phone_verified' },
					},
					{
						id: 'node_email',
						type: 'action_email',
						data: { subject: 'Welcome!' },
					},
				],
				edges: [{ id: 'edge_1', source: 'node_trigger', target: 'node_email' }],
			},
		}

		it('validates required fields and returns 400 when missing', async () => {
			const req = new Request(
				'http://localhost/api/workflows/marketing-journey/start',
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${mockInternalToken}`,
					},
					body: JSON.stringify({ orgId: 'org_123' }),
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(400)
			const data = (await res.json()) as { error: string }
			expect(data.error).toContain('Missing required parameters')
		})

		it('successfully creates workflow instance with valid payload', async () => {
			const req = new Request(
				'http://localhost/api/workflows/marketing-journey/start',
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${mockInternalToken}`,
					},
					body: JSON.stringify(validPayload),
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(200)
			const data = (await res.json()) as {
				success: boolean
				instanceId: string
				runId: string
			}
			expect(data.success).toBe(true)
			expect(data.instanceId).toBe('journey-run_xyz_789')
			expect(data.runId).toBe('run_xyz_789')

			expect(mockJourneyWorkflowCreate).toHaveBeenCalledWith({
				id: 'journey-run_xyz_789',
				params: expect.objectContaining({
					orgId: 'org_test_123',
					journeyId: 'jny_abc_456',
					runId: 'run_xyz_789',
					customerId: 'cust_999',
					graph: validPayload.graph,
				}),
			})
		})

		it('supports alias fields (tenantId, journeyGraph, journeyInstanceId)', async () => {
			const aliasPayload = {
				tenantId: 'org_alias_123',
				journeyId: 'jny_alias_456',
				journeyInstanceId: 'run_alias_789',
				customerId: 'cust_alias_999',
				journeyGraph: validPayload.graph,
			}

			const req = new Request(
				'http://localhost/workflows/marketing-journey/start',
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${mockInternalToken}`,
					},
					body: JSON.stringify(aliasPayload),
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(200)
			const data = (await res.json()) as {
				success: boolean
				instanceId: string
			}
			expect(data.success).toBe(true)
			expect(data.instanceId).toBe('journey-run_alias_789')

			expect(mockJourneyWorkflowCreate).toHaveBeenCalledWith({
				id: 'journey-run_alias_789',
				params: expect.objectContaining({
					orgId: 'org_alias_123',
					journeyId: 'jny_alias_456',
					runId: 'run_alias_789',
					customerId: 'cust_alias_999',
					graph: validPayload.graph,
				}),
			})
		})

		it('enforces Zero-PII contract: ensures no customer name, email, or phone are required', async () => {
			// Zero-PII verify: only opaque UUIDs are passed
			const zeroPiiPayload = {
				orgId: '550e8400-e29b-41d4-a716-446655440000',
				journeyId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
				runId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
				customerId: '8f12a345-1234-4567-89ab-cdef01234567',
				graph: {
					nodes: [
						{
							id: 'n1',
							type: 'trigger',
							data: { triggerType: 'phone_verified' },
						},
					],
					edges: [],
				},
			}

			const req = new Request(
				'http://localhost/api/workflows/marketing-journey/start',
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${mockInternalToken}`,
					},
					body: JSON.stringify(zeroPiiPayload),
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(200)

			const callArgs = mockJourneyWorkflowCreate.mock.calls[0][0]
			const paramsKeys = Object.keys(callArgs.params)
			expect(paramsKeys).not.toContain('name')
			expect(paramsKeys).not.toContain('email')
			expect(paramsKeys).not.toContain('phone')
		})
	})

	describe('GET /api/workflows/marketing-journey/:id', () => {
		it('retrieves status for a running workflow instance', async () => {
			const req = new Request(
				'http://localhost/api/workflows/marketing-journey/journey-run_123',
				{
					method: 'GET',
					headers: { Authorization: `Bearer ${mockInternalToken}` },
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(200)
			const data = (await res.json()) as {
				success: boolean
				instanceId: string
				status: any
			}
			expect(data.success).toBe(true)
			expect(data.instanceId).toBe('journey-run_123')
			expect(data.status).toEqual({ status: 'running', currentStep: 2 })
			expect(mockJourneyWorkflowGet).toHaveBeenCalledWith('journey-run_123')
		})

		it('returns 500 when status lookup throws', async () => {
			mockJourneyWorkflowGet.mockImplementationOnce(() => {
				throw new Error('Instance not found')
			})

			const req = new Request(
				'http://localhost/api/workflows/marketing-journey/invalid-id',
				{
					method: 'GET',
					headers: { Authorization: `Bearer ${mockInternalToken}` },
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(500)
			const data = (await res.json()) as { error: string; message: string }
			expect(data.error).toBe('Failed to retrieve workflow status')
			expect(data.message).toBe('Instance not found')
		})
	})

	describe('POST /api/workflows/marketing-journey/:id/cancel', () => {
		it('terminates a workflow instance', async () => {
			const req = new Request(
				'http://localhost/api/workflows/marketing-journey/journey-run_123/cancel',
				{
					method: 'POST',
					headers: { Authorization: `Bearer ${mockInternalToken}` },
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(200)
			const data = (await res.json()) as {
				success: boolean
				instanceId: string
				status: string
			}
			expect(data.success).toBe(true)
			expect(data.instanceId).toBe('journey-run_123')
			expect(data.status).toBe('terminated')
		})

		it('returns 500 when terminate throws', async () => {
			mockJourneyWorkflowGet.mockImplementationOnce(() => ({
				terminate: vi.fn().mockRejectedValue(new Error('Already finished')),
			}))

			const req = new Request(
				'http://localhost/api/workflows/marketing-journey/journey-run_123/cancel',
				{
					method: 'POST',
					headers: { Authorization: `Bearer ${mockInternalToken}` },
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(500)
			const data = (await res.json()) as { error: string }
			expect(data.error).toBe('Failed to terminate workflow instance')
		})
	})

	describe('Storage Migration Workflow Route', () => {
		it('handles storage migration workflow initiation', async () => {
			const req = new Request(
				'http://localhost/workflows/storage-migration/start',
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${mockInternalToken}`,
					},
					body: JSON.stringify({ migrationId: 'mig_999' }),
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(200)
			const data = (await res.json()) as {
				success: boolean
				instanceId: string
			}
			expect(data.success).toBe(true)
			expect(mockStorageWorkflowCreate).toHaveBeenCalledWith({
				id: 'mig_999',
				params: { migrationId: 'mig_999' },
			})
		})

		it('returns 400 when migrationId is missing', async () => {
			const req = new Request(
				'http://localhost/workflows/storage-migration/start',
				{
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Authorization: `Bearer ${mockInternalToken}`,
					},
					body: JSON.stringify({}),
				},
			)

			const res = await worker.fetch(req, env)
			expect(res.status).toBe(400)
		})
	})

	describe('Unknown routes', () => {
		it('returns 404 for unknown endpoints', async () => {
			const req = new Request('http://localhost/unknown/route', {
				method: 'GET',
			})
			const res = await worker.fetch(req, env)
			expect(res.status).toBe(404)
		})
	})

	describe('Scheduled Cron Trigger', () => {
		const originalFetch = globalThis.fetch

		afterEach(() => {
			globalThis.fetch = originalFetch
		})

		it('triggers scheduled cron jobs', async () => {
			const fetchMock = vi
				.fn()
				.mockImplementation(
					() =>
						new Response(JSON.stringify({ success: true }), { status: 200 }),
				)
			globalThis.fetch = fetchMock

			let waitedPromise: Promise<any> | null = null
			const ctx = {
				waitUntil: vi.fn().mockImplementation((p) => {
					waitedPromise = p
				}),
				passThroughOnException: vi.fn(),
			} as any

			await worker.scheduled({ cron: '0 2 * * *' } as any, env, ctx)

			expect(ctx.waitUntil).toHaveBeenCalled()
			await waitedPromise

			expect(fetchMock).toHaveBeenCalledWith(
				'https://app.example.com/resources/jobs/audit-log-archival',
				expect.objectContaining({
					method: 'POST',
					headers: { Authorization: `Bearer ${mockInternalToken}` },
				}),
			)
			expect(fetchMock).toHaveBeenCalledWith(
				'https://app.example.com/resources/jobs/integration-log-prune',
				expect.objectContaining({
					method: 'POST',
					headers: { Authorization: `Bearer ${mockInternalToken}` },
				}),
			)
			expect(fetchMock).toHaveBeenCalledWith(
				'https://app.example.com/resources/jobs/menu-snapshot-prune',
				expect.objectContaining({
					method: 'POST',
					headers: { Authorization: `Bearer ${mockInternalToken}` },
				}),
			)
			// Versions of deleted pages and finished schedules (#85, #180).
			expect(fetchMock).toHaveBeenCalledWith(
				'https://app.example.com/resources/jobs/website-version-prune',
				expect.objectContaining({
					method: 'POST',
					headers: { Authorization: `Bearer ${mockInternalToken}` },
				}),
			)
			// A/B tests past 60 days or at the visitor cap end (#338).
			expect(fetchMock).toHaveBeenCalledWith(
				'https://app.example.com/resources/jobs/website-experiments',
				expect.objectContaining({
					method: 'POST',
					headers: { Authorization: `Bearer ${mockInternalToken}` },
				}),
			)
		})

		it('runs MCP token cleanup, job postings expiry, the seat reconcile and the SEO jobs from the shared 0 3 trigger', async () => {
			const fetchMock = vi.fn(async (url: string) =>
				url.endsWith('/mcp-token-cleanup')
					? new Response('down', { status: 502 })
					: new Response(JSON.stringify({ success: true }), { status: 200 }),
			)
			globalThis.fetch = fetchMock as unknown as typeof fetch
			const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

			const waited: Promise<unknown>[] = []
			const ctx = {
				waitUntil: vi.fn().mockImplementation((p) => {
					waited.push(p)
				}),
				passThroughOnException: vi.fn(),
			} as any

			await worker.scheduled({ cron: '0 3 * * *' } as any, env, ctx)
			const results = await Promise.allSettled(waited)

			expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
				'https://app.example.com/resources/jobs/mcp-token-cleanup',
				'https://app.example.com/resources/jobs/job-postings-expiry',
				'https://app.example.com/resources/jobs/seat-reconcile',
				'https://app.example.com/resources/jobs/module-downgrades',
				'https://app.example.com/resources/jobs/season-resume',
				'https://app.example.com/resources/jobs/seo-rank-check',
				'https://app.example.com/resources/jobs/search-console-sync',
				'https://app.example.com/resources/jobs/gbp-metrics',
				'https://app.example.com/resources/jobs/customer-app-health',
				'https://app.example.com/resources/jobs/menu-sync?nightly=1',
				'https://app.example.com/resources/jobs/menu-check',
				'https://app.example.com/resources/jobs/payment-account-check',
				'https://app.example.com/resources/jobs/setup-reminders',
			])
			// One failing job does not stop the others from running.
			expect(results.map((result) => result.status)).toEqual([
				'rejected',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
				'fulfilled',
			])
			errorSpy.mockRestore()
		})

		it('runs GDPR erasure, voice retention and the staffing outbox from the shared daily trigger', async () => {
			const fetchMock = vi.fn(async (url: string) =>
				url.endsWith('/gdpr-erasure')
					? new Response('down', { status: 502 })
					: new Response(JSON.stringify({ success: true }), { status: 200 }),
			)
			globalThis.fetch = fetchMock as unknown as typeof fetch
			const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

			const waited: Promise<unknown>[] = []
			const ctx = {
				waitUntil: vi.fn().mockImplementation((p) => {
					waited.push(p)
				}),
				passThroughOnException: vi.fn(),
			} as any

			await worker.scheduled({ cron: '0 4 * * *' } as any, env, ctx)
			const results = await Promise.allSettled(waited)

			expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
				'https://app.example.com/resources/jobs/gdpr-erasure',
				'https://app.example.com/resources/jobs/voice-retention',
				'https://app.example.com/resources/jobs/staffing-outbox',
			])
			// One failing job does not stop the others from running.
			expect(results.map((result) => result.status)).toEqual([
				'rejected',
				'fulfilled',
				'fulfilled',
			])
			errorSpy.mockRestore()
		})

		describe('hourly regional fan-out', () => {
			const regionalEnv = () => ({
				...env,
				TENANT_API_URL: 'https://tenant-us.example.com/',
				TENANT_API_URL_KSA: 'https://tenant-ksa.example.com',
			})

			function waited() {
				const promises: Promise<unknown>[] = []
				const ctx = {
					waitUntil: vi.fn().mockImplementation((p) => {
						promises.push(p)
					}),
					passThroughOnException: vi.fn(),
				} as any
				return { ctx, promises }
			}

			it('runs the engagement sync and the staff, reservations and loyalty ticks on every regional node, plus the payments reconcile on the App', async () => {
				const fetchMock = vi.fn(
					async () => new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()

				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				const results = await Promise.allSettled(promises)

				expect(results.map((r) => r.status)).toEqual([
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
				])
				const calls = fetchMock.mock.calls.map(([url, init]: any) => [
					url,
					init.method,
					init.headers.Authorization,
				])
				const token = `Bearer ${mockInternalToken}`
				expect(calls).toEqual(
					expect.arrayContaining([
						['https://tenant-us.example.com/api/staff/tick', 'POST', token],
						['https://tenant-ksa.example.com/api/staff/tick', 'POST', token],
						[
							'https://tenant-us.example.com/api/reservations/tick',
							'POST',
							token,
						],
						[
							'https://tenant-ksa.example.com/api/reservations/tick',
							'POST',
							token,
						],
						['https://tenant-us.example.com/api/loyalty/tick', 'POST', token],
						['https://tenant-ksa.example.com/api/loyalty/tick', 'POST', token],
						[
							'https://tenant-us.example.com/api/gift-cards/tick',
							'POST',
							token,
						],
						[
							'https://tenant-ksa.example.com/api/gift-cards/tick',
							'POST',
							token,
						],
						['https://tenant-us.example.com/api/inventory/tick', 'POST', token],
						[
							'https://tenant-ksa.example.com/api/inventory/tick',
							'POST',
							token,
						],
						[
							'https://tenant-us.example.com/api/order-messages/tick',
							'POST',
							token,
						],
						[
							'https://tenant-ksa.example.com/api/order-messages/tick',
							'POST',
							token,
						],
						[
							'https://tenant-us.example.com/api/marketing/sync-engagement',
							'POST',
							token,
						],
						[
							'https://tenant-ksa.example.com/api/marketing/sync-engagement',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/reservation-payments-reconcile',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/print-sync',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/report-schedules',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/social-publish',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/impersonation-cleanup',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/restaurant-order-refunds-reconcile',
							'POST',
							token,
						],
						['https://app.example.com/resources/jobs/gbp-sync', 'POST', token],
						[
							'https://app.example.com/resources/jobs/website-publish',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/menu-schedules',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/menu-import',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/calendar-sync',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/hero-video',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/photo-quality',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/media-restyle',
							'POST',
							token,
						],
						[
							'https://app.example.com/resources/jobs/occasion-schedule',
							'POST',
							token,
						],
						[
							'https://tenant-us.example.com/api/menu/popular/tick',
							'POST',
							token,
						],
						[
							'https://tenant-ksa.example.com/api/menu/popular/tick',
							'POST',
							token,
						],
						[
							'https://tenant-us.example.com/api/guest-photos/tick',
							'POST',
							token,
						],
						[
							'https://tenant-ksa.example.com/api/guest-photos/tick',
							'POST',
							token,
						],
					]),
				)
				expect(calls).toHaveLength(34)
			})

			it('posts the payments reconcile to the App once, with the internal token and no tenant node involved', async () => {
				const fetchMock = vi.fn(
					async () => new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				await Promise.allSettled(promises)
				const reconcile = fetchMock.mock.calls.filter(([url]: any) =>
					String(url).endsWith(
						'/resources/jobs/reservation-payments-reconcile',
					),
				) as any[]
				expect(reconcile).toHaveLength(1)
				const [url, init] = reconcile[0]
				expect(url).toBe(
					'https://app.example.com/resources/jobs/reservation-payments-reconcile',
				)
				expect(init.method).toBe('POST')
				expect(init.headers.Authorization).toBe(`Bearer ${mockInternalToken}`)
				expect(init.body).toBeUndefined()
			})

			it('keeps the other hourly jobs running when the payments reconcile fails, and names it', async () => {
				const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
				const fetchMock = vi.fn(async (url: string) =>
					url.endsWith('/resources/jobs/reservation-payments-reconcile')
						? new Response('down', { status: 502, statusText: 'Bad Gateway' })
						: new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				const results = await Promise.allSettled(promises)
				expect(results.map((r) => r.status)).toEqual([
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'rejected',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
				])
				expect(String((results[5] as PromiseRejectedResult).reason)).toContain(
					'Job /resources/jobs/reservation-payments-reconcile failed: 502',
				)
				expect(errorSpy).toHaveBeenCalledWith(
					'Reservation payments reconcile failed',
					expect.objectContaining({ cron: '0 * * * *' }),
				)
				errorSpy.mockRestore()
			})

			it('sends the reservations tick an empty body so each node runs every organization', async () => {
				const fetchMock = vi.fn(
					async () => new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				await Promise.allSettled(promises)
				const ticks = fetchMock.mock.calls.filter(([url]: any) =>
					String(url).endsWith('/api/reservations/tick'),
				) as any[]
				expect(ticks).toHaveLength(2)
				for (const [, init] of ticks) {
					expect(JSON.parse(init.body)).toEqual({})
					expect(init.headers['Content-Type']).toBe('application/json')
				}
			})

			it('lists the reservations tick in the hourly fan-out after the staff tick', async () => {
				const fetchMock = vi.fn(
					async () => new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				await Promise.allSettled(promises)
				const paths = fetchMock.mock.calls.map(
					([url]: any) => new URL(String(url)).pathname,
				)
				expect(paths.indexOf('/api/reservations/tick')).toBeGreaterThan(
					paths.indexOf('/api/staff/tick'),
				)
			})

			it('sends the loyalty tick an empty body on every node, after the reservations tick', async () => {
				const fetchMock = vi.fn(
					async () => new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				await Promise.allSettled(promises)
				const ticks = fetchMock.mock.calls.filter(([url]: any) =>
					String(url).endsWith('/api/loyalty/tick'),
				) as any[]
				expect(ticks).toHaveLength(2)
				for (const [, init] of ticks) {
					expect(JSON.parse(init.body)).toEqual({})
					expect(init.headers['Content-Type']).toBe('application/json')
				}
				const paths = fetchMock.mock.calls.map(
					([url]: any) => new URL(String(url)).pathname,
				)
				expect(paths.indexOf('/api/loyalty/tick')).toBeGreaterThan(
					paths.indexOf('/api/reservations/tick'),
				)
			})

			it('sends the inventory tick an empty body on every node, and names it when a node fails', async () => {
				const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
				const fetchMock = vi.fn(async (url: string) =>
					url.startsWith('https://tenant-ksa') &&
					url.endsWith('/api/inventory/tick')
						? new Response('down', { status: 503, statusText: 'Unavailable' })
						: new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				const results = await Promise.allSettled(promises)
				const ticks = fetchMock.mock.calls.filter(([url]: any) =>
					String(url).endsWith('/api/inventory/tick'),
				) as any[]
				expect(ticks).toHaveLength(2)
				for (const [, init] of ticks) {
					expect(JSON.parse(init.body)).toEqual({})
					expect(init.headers['Content-Type']).toBe('application/json')
				}
				const rejected = results.filter((r) => r.status === 'rejected')
				expect(rejected).toHaveLength(1)
				expect(String((rejected[0] as PromiseRejectedResult).reason)).toContain(
					'Tenant inventory tick failed for https://tenant-ksa.example.com',
				)
				errorSpy.mockRestore()
			})

			it('keeps the other hourly jobs running when the loyalty tick fails, and names it', async () => {
				const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
				const fetchMock = vi.fn(async (url: string) =>
					url.startsWith('https://tenant-ksa') &&
					url.endsWith('/api/loyalty/tick')
						? new Response('down', { status: 503, statusText: 'Unavailable' })
						: new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				const results = await Promise.allSettled(promises)
				expect(results.map((r) => r.status)).toEqual([
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'rejected',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
				])
				expect(String((results[3] as PromiseRejectedResult).reason)).toContain(
					'Tenant loyalty tick failed for https://tenant-ksa.example.com',
				)
				errorSpy.mockRestore()
			})

			it('fails the loyalty tick when a node reports per-organization errors in a 200 body', async () => {
				const fetchMock = vi.fn(async (url: string) =>
					url.startsWith('https://tenant-ksa') &&
					url.endsWith('/api/loyalty/tick')
						? new Response(
								JSON.stringify({ success: false, errors: 1, orgs: 4 }),
							)
						: new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				const results = await Promise.allSettled(promises)
				expect(results.map((r) => r.status)).toEqual([
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'rejected',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
				])
				const reason = String((results[3] as PromiseRejectedResult).reason)
				expect(reason).toContain(
					'Tenant loyalty tick reported failures for https://tenant-ksa.example.com',
				)
				expect(reason).toContain('"errors":1')
			})

			it.each([
				[
					'sources parked in an earlier run',
					{ outboxParked: 0, outboxParkedTotal: 3 },
				],
				[
					'a till sale that never uploaded, still waiting from an earlier run',
					{ uploadsMissing: 0, uploadsMissingTotal: 2 },
				],
			])(
				'reports %s as a standing total without failing the run',
				async (_label, counts) => {
					const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
					const fetchMock = vi.fn(async (url: string) =>
						url.startsWith('https://tenant-us') &&
						url.endsWith('/api/loyalty/tick')
							? new Response(
									JSON.stringify({
										success: true,
										errors: 0,
										outboxParked: 0,
										outboxParkedTotal: 0,
										uploadsMissing: 0,
										uploadsMissingTotal: 0,
										...counts,
									}),
								)
							: new Response(JSON.stringify({ success: true })),
					)
					globalThis.fetch = fetchMock as any
					const { ctx, promises } = waited()
					await worker.scheduled(
						{ cron: '0 * * * *' } as any,
						regionalEnv(),
						ctx,
					)
					const results = await Promise.allSettled(promises)
					expect(results.map((r) => r.status)).toEqual([
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
						'fulfilled',
					])
					expect(warnSpy).toHaveBeenCalledWith(
						'Tenant loyalty tick: items waiting for an operator',
						expect.objectContaining({
							node: 'https://tenant-us.example.com',
							...Object.fromEntries(
								Object.entries(counts).filter(([key]) => key.endsWith('Total')),
							),
						}),
					)
					warnSpy.mockRestore()
				},
			)

			it.each([
				[
					'a source parked in this run',
					{ outboxParked: 1, outboxParkedTotal: 1 },
					'"outboxParked":1',
				],
				[
					'a till sale this run sent to review because it never uploaded',
					{ uploadsMissing: 1, uploadsMissingTotal: 1 },
					'"uploadsMissing":1',
				],
			])('fails the loyalty tick for %s', async (_label, counts, expected) => {
				const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
				const fetchMock = vi.fn(async (url: string) =>
					url.startsWith('https://tenant-us') &&
					url.endsWith('/api/loyalty/tick')
						? new Response(
								JSON.stringify({
									success: true,
									errors: 0,
									outboxParked: 0,
									outboxParkedTotal: 0,
									uploadsMissing: 0,
									uploadsMissingTotal: 0,
									...counts,
								}),
							)
						: new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				const results = await Promise.allSettled(promises)
				expect(results.map((r) => r.status)).toEqual([
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'rejected',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
				])
				const reason = String((results[3] as PromiseRejectedResult).reason)
				expect(reason).toContain(
					'Tenant loyalty tick reported failures for https://tenant-us.example.com',
				)
				expect(reason).toContain(expected)
				errorSpy.mockRestore()
			})

			it('fails the staff tick when a node reports failed tasks in a 200 body', async () => {
				// The staff aggregate's own shape: it has no outbox counts.
				const fetchMock = vi.fn(async (url: string) =>
					url.startsWith('https://tenant-us') && url.endsWith('/api/staff/tick')
						? new Response(
								JSON.stringify({
									success: false,
									orgsRan: 3,
									orgsSkipped: 0,
									orgsDeferred: 0,
									queued: 4,
									closed: 0,
									staffEmailSent: 1,
									managerAlertsSent: 0,
									errors: 2,
								}),
							)
						: new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				const results = await Promise.allSettled(promises)
				expect(results.map((r) => r.status)).toEqual([
					'fulfilled',
					'rejected',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
				])
				const reason = String((results[1] as PromiseRejectedResult).reason)
				expect(reason).toContain(
					'Tenant staff tick reported failures for https://tenant-us.example.com/',
				)
				expect(reason).toContain('"errors":2')
			})

			it('sends the staff tick an empty body so each node runs every organization', async () => {
				const fetchMock = vi.fn(
					async () => new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				await Promise.allSettled(promises)
				const tick = fetchMock.mock.calls.find(([url]: any) =>
					String(url).endsWith('/api/staff/tick'),
				) as any
				expect(JSON.parse(tick[1].body)).toEqual({})
			})

			it('keeps going when one job or one node fails, and reports which', async () => {
				const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
				const fetchMock = vi.fn(async (url: string) =>
					url.startsWith('https://tenant-ksa') &&
					url.endsWith('/api/staff/tick')
						? new Response('down', { status: 503, statusText: 'Unavailable' })
						: new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()

				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				const results = await Promise.allSettled(promises)

				// Engagement sync, reservations and loyalty ticks and payments
				// reconcile fulfilled; the staff tick failed on one node.
				expect(results.map((r) => r.status)).toEqual([
					'fulfilled',
					'rejected',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
				])
				// The healthy node still ran its tick.
				expect(fetchMock.mock.calls.map(([url]) => url)).toContain(
					'https://tenant-us.example.com/api/staff/tick',
				)
				expect(String((results[1] as PromiseRejectedResult).reason)).toContain(
					'Tenant staff tick failed for https://tenant-ksa.example.com',
				)
				errorSpy.mockRestore()
			})

			it('keeps the reservations tick running when the staff tick fails, and names it when it fails itself', async () => {
				const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
				const fetchMock = vi.fn(async (url: string) =>
					url.startsWith('https://tenant-us') &&
					url.endsWith('/api/reservations/tick')
						? new Response('down', { status: 500, statusText: 'Error' })
						: new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled({ cron: '0 * * * *' } as any, regionalEnv(), ctx)
				const results = await Promise.allSettled(promises)
				expect(results.map((r) => r.status)).toEqual([
					'fulfilled',
					'fulfilled',
					'rejected',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
					'fulfilled',
				])
				expect(String((results[2] as PromiseRejectedResult).reason)).toContain(
					'Tenant reservations tick failed for https://tenant-us.example.com',
				)
				errorSpy.mockRestore()
			})

			it('does nothing for a node that is not configured (only the App job runs)', async () => {
				const fetchMock = vi.fn(
					async (_url: string) =>
						new Response(JSON.stringify({ success: true })),
				)
				globalThis.fetch = fetchMock as any
				const { ctx, promises } = waited()
				await worker.scheduled(
					{ cron: '0 * * * *' } as any,
					{ ...env, TENANT_API_URL: undefined, TENANT_API_URL_KSA: undefined },
					ctx,
				)
				await Promise.allSettled(promises)
				expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
					'https://app.example.com/resources/jobs/reservation-payments-reconcile',
					'https://app.example.com/resources/jobs/print-sync',
					'https://app.example.com/resources/jobs/report-schedules',
					'https://app.example.com/resources/jobs/social-publish',
					'https://app.example.com/resources/jobs/impersonation-cleanup',
					'https://app.example.com/resources/jobs/restaurant-order-refunds-reconcile',
					'https://app.example.com/resources/jobs/gbp-sync',
					'https://app.example.com/resources/jobs/website-publish',
					'https://app.example.com/resources/jobs/menu-schedules',
					'https://app.example.com/resources/jobs/menu-import',
					'https://app.example.com/resources/jobs/calendar-sync',
					'https://app.example.com/resources/jobs/hero-video',
					'https://app.example.com/resources/jobs/photo-quality',
					'https://app.example.com/resources/jobs/media-restyle',
					'https://app.example.com/resources/jobs/operator-alerts',
					'https://app.example.com/resources/jobs/occasion-schedule',
				])
			})
		})

		it('stays within the five cron triggers of the free plan', async () => {
			// The tsconfig only has Workers types, so reach node:fs untyped.
			const { process: nodeProcess } = globalThis as unknown as {
				process: {
					cwd(): string
					getBuiltinModule(id: 'node:fs'): {
						readFileSync(path: string, encoding: 'utf8'): string
					}
				}
			}
			const config = nodeProcess
				.getBuiltinModule('node:fs')
				.readFileSync(`${nodeProcess.cwd()}/wrangler.jsonc`, 'utf8')
			const crons = [
				...(/"crons":\s*\[([^\]]*)\]/.exec(config)?.[1] ?? '').matchAll(
					/"([^"]+)"/g,
				),
			].map((match) => match[1])
			expect(crons.length).toBeLessThanOrEqual(5)
			expect(crons).toContain('0 * * * *')
			for (const [cron] of Object.entries(JOB_ROUTES)) {
				expect(crons).toContain(cron)
			}
		})

		it('runs the domain status sweep every 15 minutes (#139)', async () => {
			const fetchMock = vi.fn(async () => Response.json({ success: true }))
			vi.stubGlobal('fetch', fetchMock)
			const ctx = {
				waitUntil: vi.fn(),
				passThroughOnException: vi.fn(),
			} as any
			await worker.scheduled({ cron: '*/15 * * * *' } as any, env, ctx)
			// The domain sweep, form alert digest, and POS/delivery menu sync outbox share the slot (#139, #142, #74).
			expect(ctx.waitUntil).toHaveBeenCalledTimes(3)
			await Promise.all(
				ctx.waitUntil.mock.calls.map((call: unknown[]) => call[0]),
			)
			const [url, init] = fetchMock.mock.calls[0] as unknown as [
				string,
				RequestInit,
			]
			expect(url).toMatch(/\/resources\/jobs\/domain-status$/u)
			// Batched form response emails that waited out a window (#142).
			const urls = (fetchMock.mock.calls as unknown as Array<[string]>).map(
				(call) => String(call[0]),
			)
			expect(urls.some((u) => u.endsWith('/resources/jobs/form-alerts'))).toBe(
				true,
			)
			expect(urls.some((u) => u.endsWith('/resources/jobs/menu-sync'))).toBe(
				true,
			)
			expect(init.method).toBe('POST')
			expect((init.headers as Record<string, string>).Authorization).toMatch(
				/^Bearer /u,
			)
			vi.unstubAllGlobals()
		})

		it('ignores unrecognized cron schedule strings', async () => {
			const ctx = {
				waitUntil: vi.fn(),
				passThroughOnException: vi.fn(),
			} as any

			await worker.scheduled({ cron: '9 9 9 9 9' } as any, env, ctx)
			expect(ctx.waitUntil).not.toHaveBeenCalled()
		})
	})
})
