import {
	loyaltyAudienceSchema,
	type LoyaltyAudienceFilter,
} from '@repo/common/loyalty'
import { loyaltyEnabled } from '#app/utils/loyalty/access.server.ts'
import { getOperatorTenantClient } from '#app/utils/tenant-api.server.ts'

export type LoyaltyAudienceOptions =
	| { enabled: false }
	| { enabled: true; tiers: Array<{ id: string; name: string }> }

/**
 * What the broadcast editor needs to offer a loyalty audience: whether the
 * program flag is on and the tier names. The token stays on the server (no
 * `area`), and tier names are not customer data. Any failure hides the tier
 * picker rather than breaking the editor.
 */
export async function loadLoyaltyAudienceOptions(
	request: Request,
	orgSlug: string,
	orgId: string,
): Promise<LoyaltyAudienceOptions> {
	if (!(await loyaltyEnabled(orgId))) return { enabled: false }
	try {
		const { fetchTenant } = await getOperatorTenantClient(request, orgSlug, {
			claims: { loyalty: true },
		})
		const res = await fetchTenant('/operator/loyalty/tiers')
		if (!res.ok) return { enabled: true, tiers: [] }
		const body = (await res.json()) as {
			tiers?: Array<{ id: string; name: string }>
		}
		return {
			enabled: true,
			tiers: (body.tiers ?? []).map((tier) => ({
				id: tier.id,
				name: tier.name,
			})),
		}
	} catch {
		return { enabled: true, tiers: [] }
	}
}

export type LoyaltyAudienceForm =
	| { status: 'untouched' }
	| { status: 'invalid' }
	| { status: 'set'; filter: LoyaltyAudienceFilter | null }

function count(value: FormDataEntryValue | null) {
	if (typeof value !== 'string' || value.trim() === '') return undefined
	return /^\d{1,9}$/.test(value.trim()) ? Number(value.trim()) : Number.NaN
}

const KEYS = [
	'tierId',
	'minBalance',
	'maxBalance',
	'minLifetimeEarned',
] as const

function sameFilter(a: unknown, b: Record<string, unknown>) {
	if (!a || typeof a !== 'object') return false
	const left = a as Record<string, unknown>
	return KEYS.every((key) => left[key] === b[key])
}

/**
 * Reads the loyalty audience fields.
 *
 * - `untouched`: the control was not shown (flag off), or an edit left the
 *   fields as the editor loaded them (`loyaltyInitial`), so the stored rule,
 *   including one that cannot be read, is kept exactly as it is.
 * - `set` with `null`: an explicit removal (every field emptied, or "remove"
 *   ticked for an unreadable rule).
 */
export function readLoyaltyAudienceForm(
	formData: FormData,
): LoyaltyAudienceForm {
	if (formData.get('loyaltyAudience') !== '1') return { status: 'untouched' }
	const tierId = String(formData.get('loyaltyTierId') ?? '').trim()
	const minBalance = count(formData.get('loyaltyMinBalance'))
	const maxBalance = count(formData.get('loyaltyMaxBalance'))
	const minLifetimeEarned = count(formData.get('loyaltyMinLifetime'))
	const candidate = {
		...(tierId ? { tierId } : {}),
		...(minBalance !== undefined ? { minBalance } : {}),
		...(maxBalance !== undefined ? { maxBalance } : {}),
		...(minLifetimeEarned !== undefined ? { minLifetimeEarned } : {}),
	}
	const empty = Object.keys(candidate).length === 0

	const initialRaw = formData.get('loyaltyInitial')
	if (typeof initialRaw === 'string') {
		if (initialRaw === 'invalid') {
			if (formData.get('loyaltyClear') === '1') {
				return { status: 'set', filter: null }
			}
			if (empty) return { status: 'untouched' }
		} else {
			let initial: unknown = null
			try {
				initial = JSON.parse(initialRaw)
			} catch {
				initial = null
			}
			if (sameFilter(initial ?? {}, candidate)) return { status: 'untouched' }
		}
	}

	if (empty) return { status: 'set', filter: null }
	const parsed = loyaltyAudienceSchema.safeParse(candidate)
	return parsed.success
		? { status: 'set', filter: parsed.data }
		: { status: 'invalid' }
}
