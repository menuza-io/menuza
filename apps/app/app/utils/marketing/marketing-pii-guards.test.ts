import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Guest names, emails and phones live in the organization's region and reach
 * the operator UI only browser-direct (docs/tenant-data-residency.md). No App
 * server code under `marketing+/` may read a tenant-api response that carries
 * them: the campaign detail (its recipient list), journey runs or a run's
 * timeline. Those pages mint a browser token and fetch from the browser; the
 * server may read the PII-free campaign `/summary` and the journey definition.
 *
 * Checked as server code: every part of a route file except its default
 * export (the page component, which runs in the browser), and every
 * `*.server.ts` module a marketing route imports or that lives in
 * `utils/marketing/`. In those, a forbidden path in any string is refused
 * (a direct `fetch` with the token too), and `fetchTenant` must be given a
 * literal path so it can be checked.
 */

const APP_ROOT = path.resolve(import.meta.dirname, '../..')
const MARKETING_ROUTES = path.join(
	APP_ROOT,
	'routes/_app+/$orgSlug_+/marketing+',
)
const MARKETING_UTILS = path.join(APP_ROOT, 'utils/marketing')

/** tenant-api paths whose responses carry guest contacts or guest-linked runs. */
const FORBIDDEN_SERVER_PATHS: Array<{ label: string; pattern: RegExp }> = [
	{
		label: 'campaign detail (recipients)',
		// `/operator/marketing/campaigns/<id>` with nothing after the id; the
		// `/summary` sub-route is allowed.
		pattern:
			/\/operator\/marketing\/campaigns\/(?:\$\{[^}]+\}|[^/`'"?\s$]+)[`'"?]/,
	},
	{
		label: 'journey runs',
		pattern: /\/operator\/journeys\/(?:\$\{[^}]+\}|[^/`'"?\s]+)\/runs\b/,
	},
	{
		label: 'journey run timeline',
		pattern: /\/operator\/journeys\/runs\//,
	},
	{ label: 'customers', pattern: /\/operator\/customers\b/ },
]

/** The complete first argument of every `fetchTenant(...)` call in a source file. */
function fetchTenantPaths(source: string): string[] {
	const paths: string[] = []
	const call = /fetchTenant\s*\(\s*/g
	let match: RegExpExecArray | null
	while ((match = call.exec(source))) {
		const start = match.index + match[0].length
		let parenDepth = 0
		let braceDepth = 0
		let bracketDepth = 0
		let quote: string | null = null
		let end = start
		for (; end < source.length; end += 1) {
			const char = source[end]!
			if (quote) {
				if (char === '\\') {
					end += 1
					continue
				}
				if (quote === '`' && char === '$' && source[end + 1] === '{') {
					braceDepth += 1
					end += 1
					continue
				}
				if (quote === '`' && char === '}' && braceDepth > 0) {
					braceDepth -= 1
					continue
				}
				if (char === quote && braceDepth === 0) {
					quote = null
				}
				continue
			}
			if (char === "'" || char === '"' || char === '`') {
				quote = char
				continue
			}
			if (char === '(') parenDepth += 1
			else if (char === ')') {
				if (parenDepth === 0) break
				parenDepth -= 1
			} else if (char === '{') braceDepth += 1
			else if (char === '}') braceDepth -= 1
			else if (char === '[') bracketDepth += 1
			else if (char === ']') bracketDepth -= 1
			else if (
				char === ',' &&
				parenDepth === 0 &&
				braceDepth === 0 &&
				bracketDepth === 0
			) {
				break
			}
		}
		paths.push(source.slice(start, end).trim())
	}
	return paths
}

/**
 * True when a `fetchTenant` first argument is a single string or template
 * literal with a statically inspectable endpoint prefix (at least two literal
 * leading segments like `/operator/journeys`) and only single-segment
 * interpolations (`${id}`) after it. Rejects expression-only templates
 * (`` `${path}` ``) and concatenated paths (`'/operator/' + resource`).
 */
const CHECKABLE_STATIC_PATH =
	/^\/[a-z0-9_-]+\/[a-z0-9_-]+(?:\/(?:[a-z0-9_.-]+|\$\{[^}]+\}))*(?:\?[a-zA-Z0-9_=&%.-]*)?$/

function isCheckablePathLiteral(arg: string): boolean {
	if (arg.length < 2) return false
	const quote = arg[0]
	if (quote !== "'" && quote !== '"' && quote !== '`') return false
	if (arg.at(-1) !== quote) return false
	// Ensure the literal closes only at the end (no `'a' + 'b'` concatenation).
	let braceDepth = 0
	for (let i = 1; i < arg.length - 1; i += 1) {
		const char = arg[i]
		if (char === '\\') {
			i += 1
			continue
		}
		if (quote === '`' && char === '$' && arg[i + 1] === '{') {
			braceDepth += 1
			i += 1
			continue
		}
		if (quote === '`' && char === '}' && braceDepth > 0) {
			braceDepth -= 1
			continue
		}
		if (char === quote && braceDepth === 0) return false
	}
	if (braceDepth !== 0) return false
	const inner = arg.slice(1, -1)
	if (quote !== '`' && inner.includes('${')) return false
	return CHECKABLE_STATIC_PATH.test(inner)
}

/**
 * The call right after a path is an explicit write: `, { method: 'PATCH' }` or
 * `'DELETE'`. Editing or deleting a broadcast uses the same URL as the detail
 * read, but those routes answer `{ success, campaignId, status }` and never
 * the recipient list (`operator.campaign-actions.test.ts` pins that). A GET,
 * or a call with no method, is still refused.
 */
const WRITE_CALL = /^\s*,\s*\{\s*method:\s*['"](?:PATCH|DELETE)['"]/

/**
 * The rest of the `fetchTenant(...)` call after its path, up to the closing
 * parenthesis. A spread in it (`...{ method: 'GET' }`) could override the
 * method the exemption above saw, so such a call is not exempt.
 */
function callRest(source: string, from: number) {
	let depth = 0
	let end = from
	for (; end < source.length; end += 1) {
		const char = source[end]
		if (char === '(') depth += 1
		else if (char === ')') {
			if (depth === 0) break
			depth -= 1
		}
	}
	return source.slice(from, end)
}

/** Every forbidden path named anywhere in `source` (any string, any call). */
function forbiddenPaths(source: string): string[] {
	return FORBIDDEN_SERVER_PATHS.flatMap(({ label, pattern }) =>
		[...source.matchAll(new RegExp(pattern.source, 'g'))]
			.filter(
				(match) =>
					!(
						label.startsWith('campaign detail') &&
						WRITE_CALL.test(source.slice(match.index + match[0].length)) &&
						!callRest(source, match.index + match[0].length).includes('...')
					),
			)
			.map((match) => `${label}: ${match[0]}`),
	)
}

function violations(serverSource: string): string[] {
	const unchecked = fetchTenantPaths(serverSource)
		.filter((arg) => !isCheckablePathLiteral(arg))
		.map((arg) => `unchecked path expression: ${arg}`)
	return [...unchecked, ...forbiddenPaths(serverSource)]
}

/**
 * A route file without its default export, the page component that runs in
 * the browser. Prettier puts the closing brace of a top-level function at the
 * start of a line, which ends the component.
 */
function serverPart(source: string): string {
	const start = source.search(/^export default function\b/m)
	if (start === -1) return source
	const close = source.indexOf('\n}', start)
	const end = close === -1 ? source.length : close + 2
	return source.slice(0, start) + source.slice(end)
}

function sourceFiles(dir: string, match: RegExp): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name)
		if (entry.isDirectory()) return sourceFiles(full, match)
		return match.test(entry.name) && !entry.name.includes('.test.')
			? [full]
			: []
	})
}

function routeFiles(dir: string): string[] {
	return sourceFiles(dir, /\.tsx?$/)
}

/** `*.server.ts` modules the marketing routes import, plus `utils/marketing`. */
function serverModules(routes: string[]): string[] {
	const imported = routes.flatMap((file) =>
		[
			...fs
				.readFileSync(file, 'utf8')
				.matchAll(/from '#app\/([^']+\.server\.ts)'/g),
		].map((match) => path.join(APP_ROOT, match[1]!)),
	)
	const local = sourceFiles(MARKETING_UTILS, /\.server\.ts$/)
	return [...new Set([...imported, ...local])].sort()
}

describe('marketing+ never reads guest contacts on the App server', () => {
	const files = routeFiles(MARKETING_ROUTES)

	it('finds the marketing routes', () => {
		const names = files.map((file) => path.basename(file))
		expect(names).toEqual(
			expect.arrayContaining([
				'campaigns.$campaignId.tsx',
				'automations.$journeyId.runs.tsx',
				'automations.$journeyId.tsx',
			]),
		)
	})

	it.each(files.map((file) => [path.basename(file), file]))(
		'%s reads only PII-free tenant-api paths on the server',
		(_name, file) => {
			expect(violations(serverPart(fs.readFileSync(file, 'utf8')))).toEqual([])
		},
	)

	const modules = serverModules(files)

	it('finds the server modules the marketing routes use', () => {
		expect(modules.map((file) => path.relative(APP_ROOT, file))).toEqual(
			expect.arrayContaining([
				'utils/tenant-api.server.ts',
				'utils/email-branding.server.ts',
			]),
		)
	})

	it.each(modules.map((file) => [path.relative(APP_ROOT, file), file]))(
		'%s reads only PII-free tenant-api paths',
		(_name, file) => {
			expect(violations(fs.readFileSync(file, 'utf8'))).toEqual([])
		},
	)

	it('catches the calls these pages used to make', () => {
		const before = `
			fetchTenant(\`/operator/marketing/campaigns/\${encodeURIComponent(campaignId)}\`)
			fetchTenant(\`/operator/journeys/\${journeyId}/runs\`)
			fetchTenant(\`/operator/journeys/runs/\${encodeURIComponent(runId)}\`)
			fetchTenant(path)
			fetchTenant(\`\${path}\`)
			fetchTenant('/operator/' + resource)
		`
		expect(violations(before)).toHaveLength(6)
	})

	it('lets a PATCH or DELETE of a broadcast through, and still refuses a read', () => {
		const patch =
			"fetchTenant(`/operator/marketing/campaigns/${encodeURIComponent(id)}`, { method: 'PATCH', body })"
		const del =
			"fetchTenant(`/operator/marketing/campaigns/${encodeURIComponent(id)}`, {\n\tmethod: 'DELETE',\n})"
		expect(violations(patch)).toEqual([])
		expect(violations(del)).toEqual([])
		const get =
			"fetchTenant(`/operator/marketing/campaigns/${encodeURIComponent(id)}`, { method: 'GET' })"
		const bare =
			'fetchTenant(`/operator/marketing/campaigns/${encodeURIComponent(id)}`)'
		expect(violations(get)).toHaveLength(1)
		expect(violations(bare)).toHaveLength(1)
	})

	it('does not exempt a write whose method a spread could override', () => {
		const spread =
			"fetchTenant('/operator/marketing/campaigns/c1', { method: 'PATCH', ...{ method: 'GET' } })"
		expect(violations(spread)).toHaveLength(1)
	})

	it('catches a direct fetch with the token in server code', () => {
		const loader = `
			export async function loader() {
				const { jwt, tenantApiUrl } = await getOperatorTenantClient(request, orgSlug, { area: 'marketing' })
				await fetch(\`\${tenantApiUrl}/operator/marketing/campaigns/\${id}\`, { headers: { Authorization: \`Bearer \${jwt}\` } })
			}
		`
		expect(violations(serverPart(loader))).toHaveLength(1)
	})

	it('leaves the browser fetch in the page component alone', () => {
		// Top-level code starts at column 0, as Prettier writes route files.
		const route = [
			'export async function loader() {',
			'\treturn { jwt }',
			'}',
			'export default function Page() {',
			'\tuseEffect(() => {',
			'\t\tvoid fetch(`${tenantApiUrl}/operator/journeys/runs/${id}`)',
			'\t}, [])',
			'\treturn null',
			'}',
			'function helper() {',
			'\treturn fetch(`${tenantApiUrl}/operator/journeys/${id}/runs`)',
			'}',
		].join('\n')
		// The helper after the component is still server-side code.
		expect(violations(serverPart(route))).toEqual([
			'journey runs: /operator/journeys/${id}/runs',
		])
	})

	it('allows the summary, the list and the journey definition', () => {
		const allowed = `
			fetchTenant(\`/operator/marketing/campaigns/\${encodeURIComponent(campaignId)}/summary\`)
			fetchTenant('/operator/marketing/campaigns')
			fetchTenant(\`/operator/journeys/\${encodeURIComponent(journeyId)}\`)
			fetchTenant(\`/operator/journeys/\${journeyId}/publish\`, { method: 'POST' })
		`
		expect(violations(allowed)).toEqual([])
	})
})
