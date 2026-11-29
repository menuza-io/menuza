import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * One money formatter for every app (#197): a guard that fails when a new
 * currency formatter appears outside `@repo/common/money-format`. Display
 * money goes through `formatMinor`, `formatMajor`, `formatCompact`,
 * `formatDifference` or `createMoneyFormatter`; nothing else builds an
 * `Intl.NumberFormat` currency formatter or defines its own `formatMoney`.
 */
const ROOT = path.resolve(import.meta.dirname, '../../..')
const SKIP_DIRS = new Set([
	'node_modules',
	'.git',
	'dist',
	'build',
	'.react-router',
	'.expo',
	'.astro',
	'.turbo',
	'.wrangler',
	'coverage',
	'docs',
	'locales',
	// A nested checkout some tooling leaves in the workspace.
	'menuza',
])
const EXTENSIONS = new Set(['.ts', '.tsx', '.astro', '.mjs', '.js', '.cjs'])

/**
 * Where a currency `Intl.NumberFormat` may still live, and why.
 *  - the package itself;
 *  - `money.ts`: reads a currency's number of decimals (no text);
 *  - `print-ticket.ts`: kitchen tickets and receipts keep their fixed formats
 *    and are never routed through display formatting.
 */
const CURRENCY_INTL_ALLOWED = new Set([
	'packages/common/src/money-format.ts',
	'packages/common/src/money.ts',
	'packages/common/src/print-ticket.ts',
])

function sourceFiles(directory: string, found: string[] = []): string[] {
	for (const entry of readdirSync(directory)) {
		const full = path.join(directory, entry)
		if (SKIP_DIRS.has(entry)) continue
		const stats = statSync(full)
		if (stats.isDirectory()) sourceFiles(full, found)
		else if (
			EXTENSIONS.has(path.extname(entry)) &&
			!/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry) &&
			!/\.d\.ts$/.test(entry)
		) {
			found.push(full)
		}
	}
	return found
}

const files = sourceFiles(ROOT).map((file) => ({
	relative: path.relative(ROOT, file).split(path.sep).join('/'),
	source: readFileSync(file, 'utf8'),
}))

describe('one money formatter (#197)', () => {
	it('finds the workspace to scan', () => {
		expect(files.length).toBeGreaterThan(1000)
		expect(
			files.some((f) => f.relative === 'packages/common/src/money-format.ts'),
		).toBe(true)
	})

	it('builds no currency Intl.NumberFormat outside the package', () => {
		const offenders = files
			.filter(({ relative }) => !CURRENCY_INTL_ALLOWED.has(relative))
			.filter(({ source }) => /style:\s*['"`]currency['"`]/.test(source))
			.map(({ relative }) => relative)
		expect(offenders).toEqual([])
	})

	it('defines no formatter of its own beside the package', () => {
		// A function (or an arrow function) declared under one of these names. A
		// binding to the package's own factory (`const money = createMoneyFormatter(...)`)
		// is not a formatter of its own.
		const definition =
			/(?:\bfunction\s+|\b(?:const|let)\s+)(formatMoney|formatMoneyMinor|formatMinor|formatMajor|formatCurrency|formatCents|formatPrice|formatMenuPrice|formatCateringMoney|formatEmailPrice|formatAlertMoney|formatLocationPrice|formatLoyaltyMoney|formatGiftCardMoney|formatAttributionMoney|formatDollars)\b\s*(?:\(|=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|\w+\s*=>))/
		const offenders = files
			.filter(
				({ relative }) => relative !== 'packages/common/src/money-format.ts',
			)
			.filter(({ source }) => definition.test(source))
			.map(({ relative }) => relative)
		expect(offenders).toEqual([])
	})

	it('names the receipt exception', () => {
		const ticket = files.find(
			(f) => f.relative === 'packages/common/src/print-ticket.ts',
		)!
		expect(ticket.source).toMatch(/style:\s*'currency'/)
	})
})
