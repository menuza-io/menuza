import fs from 'node:fs'
import path from 'node:path'
import { db, eq, Organization } from '@repo/database'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setupTestOrgWithUser } from '#tests/test-utils.ts'
import { action, loader } from './assistant-speech.ts'

const auth = vi.hoisted(() => ({ userId: 'nobody' as string | null }))
vi.mock('@repo/auth', async (importOriginal) => ({
	...(await importOriginal<Record<string, unknown>>()),
	requireUserId: vi.fn(async () => {
		if (!auth.userId) throw new Response('Unauthorized', { status: 401 })
		return auth.userId
	}),
}))

const ENV_KEYS = [
	'ASSISTANT_SPEECH_BASE_URL',
	'ASSISTANT_SPEECH_API_KEY',
	'ASSISTANT_SPEECH_MODEL',
	'ASSISTANT_SPEECH_DATA_REGION',
	'ASSISTANT_SPEECH_MOCK',
	'MOCKS',
] as const
const saved: Record<string, string | undefined> = {}
// The generated env types make these keys read-only: tests set them for real.
const env = process.env as Record<string, string | undefined>

function configure(values: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
	for (const key of ENV_KEYS) {
		if (values[key] === undefined) delete env[key]
		else env[key] = values[key]
	}
}

const SECRET_BYTES = new Uint8Array([7, 7, 7, 1, 2, 3, 4, 5, 6, 7, 8, 9])

function post(fields: Record<string, string>, audio?: Blob | null) {
	const form = new FormData()
	const { orgSlug, ...rest } = fields
	for (const [key, value] of Object.entries(rest)) form.append(key, value)
	if (audio !== null) {
		form.append(
			'audio',
			audio ?? new Blob([SECRET_BYTES], { type: 'audio/webm;codecs=opus' }),
			'speech.webm',
		)
	}
	const url = `http://localhost:3001/resources/assistant-speech?orgSlug=${orgSlug ?? ''}`
	// A multipart body is sent with its length, as a browser's form upload is.
	return multipart(url, form)
}

async function multipart(url: string, form: FormData) {
	const probe = new Request(url, { method: 'POST', body: form })
	const bytes = new Uint8Array(await probe.arrayBuffer())
	return action({
		request: new Request(url, {
			method: 'POST',
			headers: {
				'content-type': probe.headers.get('content-type')!,
				'content-length': String(bytes.byteLength),
			},
			body: bytes,
		}),
		params: {},
		context: {},
	} as never)
}

function get(orgSlug: string) {
	return loader({
		request: new Request(
			`http://localhost:3001/resources/assistant-speech?orgSlug=${orgSlug}`,
		),
		params: {},
		context: {},
	} as never)
}

describe('assistant speech route (#320)', () => {
	let org: { id: string; slug: string }

	beforeEach(async () => {
		for (const key of ENV_KEYS) saved[key] = env[key]
		configure({
			ASSISTANT_SPEECH_BASE_URL: 'https://speech.example.test/v1',
			ASSISTANT_SPEECH_API_KEY: 'speech-key',
			ASSISTANT_SPEECH_MODEL: 'whisper-test',
			ASSISTANT_SPEECH_DATA_REGION: 'us',
		})
		const setup = await setupTestOrgWithUser('admin')
		org = setup.organization
		auth.userId = setup.user.id
		await db
			.update(Organization)
			.set({ dataRegion: 'us' })
			.where(eq(Organization.id, org.id))
	})

	afterEach(() => {
		for (const key of ENV_KEYS) {
			if (saved[key] === undefined) delete env[key]
			else env[key] = saved[key]
		}
		vi.restoreAllMocks()
	})

	describe('what the microphone may use', () => {
		it('allows cloud speech and the route for a US organization with a speech service', async () => {
			expect(await (await get(org.slug)).json()).toEqual({
				policy: 'cloud',
				upload: true,
			})
		})

		it('keeps a KSA organization on the device, and offers no route', async () => {
			await db
				.update(Organization)
				.set({ dataRegion: 'ksa' })
				.where(eq(Organization.id, org.id))
			expect(await (await get(org.slug)).json()).toEqual({
				policy: 'on-device',
				upload: false,
			})
		})

		it('offers no route where the speech service is in another region, or none is set up', async () => {
			configure({
				ASSISTANT_SPEECH_BASE_URL: 'https://speech.example.test/v1',
				ASSISTANT_SPEECH_API_KEY: 'speech-key',
				ASSISTANT_SPEECH_MODEL: 'whisper-test',
				ASSISTANT_SPEECH_DATA_REGION: 'ksa',
			})
			expect(await (await get(org.slug)).json()).toEqual({
				policy: 'cloud',
				upload: false,
			})
			configure({})
			expect(await (await get(org.slug)).json()).toEqual({
				policy: 'cloud',
				upload: false,
			})
		})

		it('refuses a plain http speech service (the recording would travel in the clear)', async () => {
			configure({
				ASSISTANT_SPEECH_BASE_URL: 'http://speech.example.com/v1',
				ASSISTANT_SPEECH_API_KEY: 'speech-key',
				ASSISTANT_SPEECH_MODEL: 'whisper-test',
				ASSISTANT_SPEECH_DATA_REGION: 'us',
			})
			expect(
				(await (await get(org.slug)).json()) as { upload: boolean },
			).toMatchObject({
				upload: false,
			})
		})

		it('is for members of the organization only', async () => {
			auth.userId = null
			await expect(get(org.slug)).rejects.toMatchObject({ status: 401 })
			const other = await setupTestOrgWithUser('admin')
			auth.userId = other.user.id
			await expect(get(org.slug)).rejects.toBeInstanceOf(Response)
		})
	})

	describe('turning a recording into words', () => {
		it('sends the recording to the speech service once and answers with the words only', async () => {
			let sent: { url: string; init: RequestInit } | null = null
			const fetchSpy = vi
				.spyOn(globalThis, 'fetch')
				.mockImplementation(async (url, init) => {
					sent = { url: String(url), init: init ?? {} }
					return Response.json({
						text: '  Pause delivery\u0000 for 30 minutes  ',
					})
				})
			const res = await post({ orgSlug: org.slug, language: 'en' })
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({
				text: 'Pause delivery for 30 minutes',
			})
			expect(fetchSpy).toHaveBeenCalledTimes(1)
			expect(sent!.url).toBe(
				'https://speech.example.test/v1/audio/transcriptions',
			)
			expect((sent!.init.headers as Record<string, string>).Authorization).toBe(
				'Bearer speech-key',
			)
			const form = sent!.init.body as FormData
			expect(form.get('model')).toBe('whisper-test')
			expect(form.get('language')).toBe('en')
			const file = form.get('file') as File
			expect(new Uint8Array(await file.arrayBuffer())).toEqual(SECRET_BYTES)
		})

		it('works in Arabic', async () => {
			vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
				expect((init!.body as FormData).get('language')).toBe('ar')
				return Response.json({ text: 'أوقف التوصيل' })
			})
			const res = await post({ orgSlug: org.slug, language: 'ar' })
			expect(await res.json()).toEqual({ text: 'أوقف التوصيل' })
		})

		it('uses the local emulator without calling anything (MOCKS)', async () => {
			configure({ MOCKS: 'true' })
			const fetchSpy = vi.spyOn(globalThis, 'fetch')
			const res = await post({ orgSlug: org.slug, language: 'en' })
			expect(await res.json()).toEqual({
				text: 'Pause delivery for thirty minutes',
			})
			const arabic = await post({ orgSlug: org.slug, language: 'ar' })
			expect(((await arabic.json()) as { text: string }).text).toMatch(/[؀-ۿ]/)
			expect(fetchSpy).not.toHaveBeenCalled()
		})

		it('refuses a KSA organization before anything leaves: no recording is sent anywhere', async () => {
			await db
				.update(Organization)
				.set({ dataRegion: 'ksa' })
				.where(eq(Organization.id, org.id))
			const fetchSpy = vi.spyOn(globalThis, 'fetch')
			const res = await post({ orgSlug: org.slug, language: 'en' })
			expect(res.status).toBe(403)
			expect(await res.json()).toEqual({ error: 'not_allowed' })
			expect(fetchSpy).not.toHaveBeenCalled()
		})

		it('refuses when the speech service belongs to another region', async () => {
			configure({
				ASSISTANT_SPEECH_BASE_URL: 'https://speech.example.test/v1',
				ASSISTANT_SPEECH_API_KEY: 'speech-key',
				ASSISTANT_SPEECH_MODEL: 'whisper-test',
				ASSISTANT_SPEECH_DATA_REGION: 'ksa',
			})
			const fetchSpy = vi.spyOn(globalThis, 'fetch')
			expect((await post({ orgSlug: org.slug, language: 'en' })).status).toBe(
				403,
			)
			expect(fetchSpy).not.toHaveBeenCalled()
		})

		it('refuses bad input: language, missing audio, empty, oversized, wrong type', async () => {
			const fetchSpy = vi.spyOn(globalThis, 'fetch')
			expect((await post({ orgSlug: org.slug, language: 'fr' })).status).toBe(
				400,
			)
			expect(
				(await post({ orgSlug: org.slug, language: 'en' }, null)).status,
			).toBe(400)
			expect(
				(
					await post(
						{ orgSlug: org.slug, language: 'en' },
						new Blob([], { type: 'audio/webm' }),
					)
				).status,
			).toBe(400)
			expect(
				(
					await post(
						{ orgSlug: org.slug, language: 'en' },
						new Blob([new Uint8Array(2_000_001)], { type: 'audio/webm' }),
					)
				).status,
			).toBe(413)
			expect(
				(
					await post(
						{ orgSlug: org.slug, language: 'en' },
						new Blob([SECRET_BYTES], { type: 'text/plain' }),
					)
				).status,
			).toBe(415)
			expect(fetchSpy).not.toHaveBeenCalled()
		})

		it('refuses a body with no length, and a body bigger than it said, without buffering it', async () => {
			const url = `http://localhost:3001/resources/assistant-speech?orgSlug=${org.slug}`
			const stream = (chunks: number, size: number) => {
				let sent = 0
				let pulled = 0
				const body = new ReadableStream<Uint8Array>({
					pull(controller) {
						if (sent === chunks) return controller.close()
						sent++
						pulled += size
						controller.enqueue(new Uint8Array(size))
					},
				})
				return { body, pulled: () => pulled }
			}
			const send = (headers: Record<string, string>, body: ReadableStream) =>
				action({
					request: new Request(url, {
						method: 'POST',
						headers: {
							'content-type': 'multipart/form-data; boundary=x',
							...headers,
						},
						body,
						duplex: 'half',
					} as RequestInit),
					params: {},
					context: {},
				} as never)
			// Chunked: no Content-Length at all.
			expect((await send({}, stream(2, 1000).body)).status).toBe(411)
			// A lying Content-Length: the read stops at the cap, not at the end.
			const big = stream(1000, 100_000)
			const res = await send({ 'content-length': '500' }, big.body)
			expect(res.status).toBe(413)
			expect(big.pulled()).toBeLessThan(5_000_000)
		})

		it('checks the organization and the region before it reads the body', async () => {
			await db
				.update(Organization)
				.set({ dataRegion: 'ksa' })
				.where(eq(Organization.id, org.id))
			const url = `http://localhost:3001/resources/assistant-speech?orgSlug=${org.slug}`
			const request = new Request(url, {
				method: 'POST',
				headers: {
					'content-type': 'multipart/form-data; boundary=x',
					'content-length': '1000',
				},
				body: new ReadableStream<Uint8Array>({ start() {} }),
				duplex: 'half',
			} as RequestInit)
			const res = await action({ request, params: {}, context: {} } as never)
			expect(res.status).toBe(403)
			expect(request.bodyUsed).toBe(false)
			expect(request.body?.locked).toBe(false)
		})

		it('says so when the speech service fails, and sends nothing back but the error', async () => {
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(
				new Response('down', { status: 500 }),
			)
			const res = await post({ orgSlug: org.slug, language: 'en' })
			expect(res.status).toBe(502)
			expect(await res.json()).toEqual({ error: 'failed' })
		})

		it('only accepts POST, and a member of the organization', async () => {
			expect(
				(
					await action({
						request: new Request(
							'http://localhost:3001/resources/assistant-speech',
							{
								method: 'DELETE',
							},
						),
						params: {},
						context: {},
					} as never)
				).status,
			).toBe(405)
			const other = await setupTestOrgWithUser('admin')
			auth.userId = other.user.id
			await expect(
				post({ orgSlug: org.slug, language: 'en' }),
			).rejects.toBeInstanceOf(Response)
		})
	})

	describe('no audio is stored', () => {
		it('never logs the recording, and the answer carries words only', async () => {
			const logs = ['log', 'info', 'warn', 'error', 'debug'].map((method) =>
				vi.spyOn(console, method as 'log').mockImplementation(() => {}),
			)
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(
				Response.json({ text: 'hello', audio: 'AAAA' }),
			)
			const res = await post({ orgSlug: org.slug, language: 'en' })
			// Whatever else the speech service sent back, only the words are kept.
			expect(await res.json()).toEqual({ text: 'hello' })
			for (const log of logs) {
				expect(JSON.stringify(log.mock.calls)).not.toContain('7,7,7')
			}
		})

		it('has no way to write: the route and its helper import no storage and no file system', () => {
			const files = [
				'app/routes/resources+/assistant-speech.ts',
				'app/utils/ai/assistant-speech.server.ts',
			]
			for (const file of files) {
				const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8')
				const imports = [...source.matchAll(/from '([^']+)'/g)].map(
					(m) => m[1]!,
				)
				for (const specifier of imports) {
					expect(specifier).not.toMatch(
						/^(node:)?fs|storage|s3|r2|@repo\/database$|@aws-sdk/i,
					)
				}
				expect(source).not.toMatch(
					/writeFile|createWriteStream|\.put\(|PutObject/,
				)
			}
		})
	})
})
