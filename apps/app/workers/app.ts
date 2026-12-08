/// <reference types="@cloudflare/workers-types" />

// Worker entry for the operator app (Cloudflare Workers).
import './polyfill-crypto.ts'
import { TRACE_ID_HEADER, withTraceId } from '@repo/common/trace-id'
import {
	createContext,
	createRequestHandler,
	RouterContextProvider,
} from 'react-router'
import { executionContext } from '../app/utils/after-response.server.ts'
import { credentialRateLimitFor } from '../app/utils/credential-routes.ts'
import { installDevEmailCapture } from './dev-email-capture.ts'
import { installDevS3Mock } from './dev-s3-mock.ts'
import { applyWorkerEnv } from './worker-env.ts'

// Durable Object classes must be exported from the Worker entry.
export { ChatOrg } from './chat-org.ts'

const cloudflareContext = createContext<{
	env: Env
	ctx: ExecutionContext
}>()

async function rateLimitCredentialRoutes(request: Request) {
	// Playwright runs many fast logins from one address.
	if (!import.meta.env.PROD || process.env.PLAYWRIGHT_TEST_BASE_URL) return null
	const limit = credentialRateLimitFor(
		request.method,
		new URL(request.url).pathname,
	)
	if (!limit) return null

	const [{ checkRateLimit, createRateLimitResponse }, { getClientIp }] =
		await Promise.all([
			import('../app/utils/rate-limit.server.ts'),
			import('@repo/security'),
		])
	const result = await checkRateLimit(
		{ type: 'ip', value: getClientIp(request) },
		limit,
	)
	return result.allowed ? null : createRateLimitResponse(result.resetAt)
}

type RequestHandler = ReturnType<typeof createRequestHandler>

/** Sets the trace id on a response; an immutable one is copied first. */
function withTraceHeader(response: Response, traceId: string): Response {
	if (response.headers.get(TRACE_ID_HEADER) === traceId) return response
	try {
		response.headers.set(TRACE_ID_HEADER, traceId)
		return response
	} catch {
		const copy = new Response(response.body, response)
		copy.headers.set(TRACE_ID_HEADER, traceId)
		return copy
	}
}

let requestHandler: RequestHandler | undefined
let requestHandlerPromise: Promise<RequestHandler> | undefined

export default {
	async fetch(incoming: Request, env: Env, ctx: ExecutionContext) {
		// One trace id per request (#385): the page's own when the browser sent
		// one, else new. Everything downstream, the logger, the PostHog capture
		// and the error page, reads it from this header.
		const { request, traceId } = withTraceId(incoming)
		applyWorkerEnv(env)

		// Fast-path `/assets/app/*` and `/assets/manifest-*` before loading the
		// full React Router server build and unrelated app modules, so static JS
		// chunks never wait for SSR initialization on a cold isolate.
		const [databaseModule, privateClientCodeModule, sessionGateModule] =
			await Promise.all([
				import('@repo/database'),
				import('../app/utils/private-client-code.server.ts'),
				import('../app/utils/session-gate.server.ts'),
			])
		databaseModule.bindCloudflareD1(env.DB)

		// Logged-in UI code (`/assets/app/*`) needs a valid session; logged-out
		// visitors get a 404, and `/__manifest` never names private routes to
		// them. See `app/utils/route-visibility.ts`.
		const { hasActiveSession } = sessionGateModule
		const gatedAsset = await privateClientCodeModule.serveGatedAsset(request, {
			assets: env.ASSETS,
			hasSession: hasActiveSession,
		})
		if (gatedAsset) return gatedAsset

		installDevS3Mock(env)
		installDevEmailCapture(env)
		const [
			cacheModule,
			linguiModule,
			siteDataModule,
			tenantApiModule,
			chatNamespaceModule,
			chatUpgradeModule,
		] = await Promise.all([
			import('@repo/cache'),
			import('../app/modules/lingui/lingui.server.ts'),
			import('../app/utils/sites/kv-cache.server.ts'),
			import('../app/utils/tenant-api-service.server.ts'),
			import('../app/utils/chat/namespace.server.ts'),
			import('../app/utils/chat/upgrade.server.ts'),
		])
		requestHandlerPromise ??= import('virtual:react-router/server-build').then(
			(build) => {
				// The server build initializes Varlock before route modules load.
				// Reapply bindings after that bootstrap so runtime values still win.
				applyWorkerEnv(env)
				return createRequestHandler(build, import.meta.env.MODE)
			},
		)
		requestHandler ??= await requestHandlerPromise
		cacheModule.bindCacheKV(env.CACHE)
		siteDataModule.bindSiteDataKV((env as any).SITES_DATA_KV)
		if ((env as any).TENANT_API) {
			tenantApiModule.bindTenantApiService((env as any).TENANT_API)
		}
		chatNamespaceModule.bindChatNamespace(env.CHAT_ORG)

		// Chat WebSockets bypass the React Router handler: they are authenticated
		// here and forwarded to the organization's Durable Object.
		const chatResponse = await chatUpgradeModule.handleChatRequest(request)
		if (chatResponse) return chatResponse

		// The Express server rate-limits credential routes, but this entry does
		// not run it. Mirror its strictest tier (10/min per client IP) so password
		// guessing, signup and token refresh are throttled here too.
		const limited = await rateLimitCredentialRoutes(request)
		if (limited) return limited

		// `/__manifest` only returns route metadata JSON and never uses Lingui.
		const isRouteDiscovery =
			new URL(request.url).pathname ===
			privateClientCodeModule.ROUTE_DISCOVERY_PATH
		if (!isRouteDiscovery) {
			await linguiModule.ensureLinguiRequestLocale(request)
		}

		const loadContext = new RouterContextProvider()
		loadContext.set(cloudflareContext, { env, ctx })
		loadContext.set(executionContext, ctx)

		const response = await requestHandler(request, loadContext)
		const filtered = await privateClientCodeModule.filterRouteDiscovery(
			request,
			response,
			{ hasSession: hasActiveSession },
		)
		return withTraceHeader(filtered, traceId)
	},
} satisfies ExportedHandler<Env>
