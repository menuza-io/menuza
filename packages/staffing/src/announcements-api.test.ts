import { describe, expect, it } from 'vitest'
import {
	announcementCreateSchema,
	announcementListQuerySchema,
	announcementReadSchema,
} from './announcements-api.ts'

const base = {
	title: 'Meeting',
	body: 'Team meeting on Friday',
	audience: 'everyone' as const,
	expiresAt: 1_800_000_000_000,
}

describe('announcementCreateSchema', () => {
	it('accepts an announcement for everyone, a position or a scope', () => {
		expect(announcementCreateSchema.safeParse(base).success).toBe(true)
		for (const audience of ['position', 'scope'] as const) {
			expect(
				announcementCreateSchema.safeParse({
					...base,
					audience,
					audienceId: 'abc',
				}).success,
			).toBe(true)
		}
	})

	it('requires an audience id exactly when the audience is not everyone', () => {
		expect(
			announcementCreateSchema.safeParse({ ...base, audience: 'scope' })
				.success,
		).toBe(false)
		expect(
			announcementCreateSchema.safeParse({ ...base, audienceId: 'abc' })
				.success,
		).toBe(false)
	})

	it('requires words, an expiry and refuses unknown fields', () => {
		for (const patch of [
			{ title: '   ' },
			{ body: '!!!' },
			{ title: 'x'.repeat(121) },
			{ body: 'x'.repeat(2001) },
			{ expiresAt: undefined },
			{ expiresAt: -1 },
			{ unknown: true },
		]) {
			expect(
				announcementCreateSchema.safeParse({ ...base, ...patch }).success,
				JSON.stringify(patch),
			).toBe(false)
		}
	})

	it('trims the words', () => {
		const parsed = announcementCreateSchema.parse({
			...base,
			title: '  Hello  ',
		})
		expect(parsed.title).toBe('Hello')
	})
})

describe('announcementListQuerySchema and announcementReadSchema', () => {
	it('defaults to hiding expired ones and refuses other values', () => {
		expect(announcementListQuerySchema.parse({}).includeExpired).toBe(false)
		expect(
			announcementListQuerySchema.parse({ includeExpired: 'true' })
				.includeExpired,
		).toBe(true)
		expect(
			announcementListQuerySchema.safeParse({ includeExpired: 'yes' }).success,
		).toBe(false)
	})

	it('needs one announcement id', () => {
		expect(
			announcementReadSchema.safeParse({ announcementId: 'a' }).success,
		).toBe(true)
		expect(announcementReadSchema.safeParse({}).success).toBe(false)
		expect(
			announcementReadSchema.safeParse({ announcementId: 'a', extra: 1 })
				.success,
		).toBe(false)
	})
})
