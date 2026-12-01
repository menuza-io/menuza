// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { tokenExpired, useLoaderToken } from './use-loader-token.ts'

const mockRevalidator: {
	state: 'idle' | 'loading'
	revalidate: ReturnType<typeof vi.fn>
} = {
	state: 'idle',
	revalidate: vi.fn(),
}

vi.mock('react-router', () => ({
	useRevalidator: () => mockRevalidator,
}))

function jwtWith(claims: Record<string, unknown>) {
	const encode = (value: unknown) =>
		btoa(JSON.stringify(value))
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=+$/, '')
	return `${encode({ alg: 'HS256' })}.${encode(claims)}.sig`
}

describe('tokenExpired', () => {
	const now = Date.UTC(2026, 10, 13, 12)
	const seconds = now / 1000

	it('is true once exp has passed or is within a minute', () => {
		expect(tokenExpired(jwtWith({ exp: seconds - 1 }), now)).toBe(true)
		expect(tokenExpired(jwtWith({ exp: seconds + 30 }), now)).toBe(true)
	})

	it('is false for a token with time left, so a refusal is not retried', () => {
		expect(tokenExpired(jwtWith({ exp: seconds + 600 }), now)).toBe(false)
	})

	it('is false for a token it cannot read', () => {
		expect(tokenExpired(undefined, now)).toBe(false)
		expect(tokenExpired('not-a-jwt', now)).toBe(false)
		expect(tokenExpired('a.%%%.c', now)).toBe(false)
		expect(tokenExpired(jwtWith({}), now)).toBe(false)
	})
})

describe('useLoaderToken', () => {
	beforeEach(() => {
		mockRevalidator.state = 'idle'
		mockRevalidator.revalidate.mockReset()
	})

	it('settles a pending refresh when revalidation finishes with the same JWT', () => {
		const expired = jwtWith({ exp: Math.floor(Date.now() / 1000) - 60 })
		const fresh = jwtWith({ exp: Math.floor(Date.now() / 1000) + 600 })

		const { result, rerender } = renderHook(
			({ jwt }: { jwt: string }) => useLoaderToken(jwt),
			{ initialProps: { jwt: fresh } },
		)
		expect(result.current.reloadKey).toBe(0)

		act(() => {
			expect(result.current.refreshIfExpired(expired)).toBe(true)
			// Coalesces concurrent 401s while a refresh is in flight.
			expect(result.current.refreshIfExpired(expired)).toBe(true)
		})
		expect(mockRevalidator.revalidate).toHaveBeenCalledTimes(1)

		// Revalidation runs and completes with an unchanged JWT string.
		mockRevalidator.state = 'loading'
		rerender({ jwt: fresh })
		expect(result.current.reloadKey).toBe(0)

		mockRevalidator.state = 'idle'
		rerender({ jwt: fresh })
		expect(result.current.reloadKey).toBe(1)

		// Subsequent refusal of the same expired token is not retried in a loop.
		act(() => {
			expect(result.current.refreshIfExpired(expired)).toBe(false)
		})
		expect(mockRevalidator.revalidate).toHaveBeenCalledTimes(1)
	})

	it('stops retrying when revalidation keeps the same expired JWT', () => {
		const expired = jwtWith({ exp: Math.floor(Date.now() / 1000) - 60 })

		const { result, rerender } = renderHook(
			({ jwt }: { jwt: string }) => useLoaderToken(jwt),
			{ initialProps: { jwt: expired } },
		)

		act(() => {
			expect(result.current.refreshIfExpired(expired)).toBe(true)
		})
		expect(mockRevalidator.revalidate).toHaveBeenCalledTimes(1)

		// Revalidation fails / keeps the same expired token.
		mockRevalidator.state = 'loading'
		rerender({ jwt: expired })
		mockRevalidator.state = 'idle'
		rerender({ jwt: expired })
		expect(result.current.reloadKey).toBe(1)

		// Consumer retries with the still-expired token, gets 401 -> stops looping.
		act(() => {
			expect(result.current.refreshIfExpired(expired)).toBe(false)
		})
		expect(mockRevalidator.revalidate).toHaveBeenCalledTimes(1)
	})

	it('settles once when revalidation delivers a new JWT', () => {
		const expired = jwtWith({ exp: Math.floor(Date.now() / 1000) - 60 })
		const fresh = jwtWith({ exp: Math.floor(Date.now() / 1000) + 600 })

		const { result, rerender } = renderHook(
			({ jwt }: { jwt: string }) => useLoaderToken(jwt),
			{ initialProps: { jwt: expired } },
		)

		act(() => {
			expect(result.current.refreshIfExpired(expired)).toBe(true)
		})
		mockRevalidator.state = 'loading'
		rerender({ jwt: expired })

		mockRevalidator.state = 'idle'
		rerender({ jwt: fresh })
		expect(result.current.reloadKey).toBe(1)
		expect(result.current.token()).toBe(fresh)
	})
})
