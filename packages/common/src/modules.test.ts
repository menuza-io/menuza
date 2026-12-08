import { describe, expect, it } from 'vitest'
import {
	buildComparisonTable,
	computeModuleLocks,
	defaultPlanModules,
	isModuleInUse,
	isRegisteredModuleFlag,
	MODULE_KEYS,
	MODULES,
	modulesLostByPlanChange,
	moduleForFlag,
	parsePlanModules,
	parseStoredPlanModules,
	planIncludingModule,
	resolveModule,
	type ModuleKey,
	type ModuleResolution,
	type PlanModuleSet,
} from './modules.ts'

const NOW = new Date('2026-12-02T12:00:00Z')
const DAY = 86_400_000

const base: PlanModuleSet = {
	slug: 'base',
	name: 'Base',
	modules: ['print_shop'],
}
const plus: PlanModuleSet = {
	slug: 'plus',
	name: 'Plus',
	modules: [...MODULE_KEYS],
}

describe('registry', () => {
	it('registers each module once with a master flag and unique flags', () => {
		const flags = MODULES.flatMap((m) => [
			m.masterFlag,
			...m.subFeatures.map((s) => s.flag),
		])
		expect(new Set(flags).size).toBe(flags.length)
		expect(MODULES.map((m) => m.key)).toEqual([...MODULE_KEYS])
		for (const module of MODULES) {
			expect(moduleForFlag(module.masterFlag)).toEqual({
				module,
				master: true,
			})
			expect(module.masterFlag.endsWith('.enabled')).toBe(true)
			for (const sub of module.subFeatures) {
				expect(sub.flag.startsWith(`${module.masterFlag.split('.')[0]}.`)).toBe(
					true,
				)
				expect(moduleForFlag(sub.flag)?.master).toBe(false)
			}
		}
	})

	it('leaves unregistered keys alone', () => {
		expect(isRegisteredModuleFlag('staffing.some_number')).toBe(false)
		expect(isRegisteredModuleFlag('loyalty.unknown')).toBe(false)
		expect(isRegisteredModuleFlag('account.test')).toBe(false)
		expect(isRegisteredModuleFlag('staffing.enabled')).toBe(true)
	})

	it('has a documented default registry that never grants a module to an unknown plan', () => {
		expect(defaultPlanModules('base')).toEqual(['print_shop'])
		expect(defaultPlanModules('plus')).toEqual([...MODULE_KEYS])
	})
})

describe('parsePlanModules', () => {
	it('reads a comma separated list and drops unknown keys', () => {
		expect(
			parsePlanModules({
				metadata: { modules: 'loyalty, staffing,nonsense' },
				name: 'Base',
			}),
		).toEqual(['staffing', 'loyalty'])
	})
	it('reads a JSON list', () => {
		expect(
			parsePlanModules({ metadata: { modules: '["staffing","print_shop"]' } }),
		).toEqual(['staffing', 'print_shop'])
	})
	it('treats empty, none and broken metadata as no modules (never the default)', () => {
		expect(
			parsePlanModules({ metadata: { modules: '' }, name: 'Plus' }),
		).toEqual([])
		expect(
			parsePlanModules({ metadata: { modules: 'none' }, name: 'Plus' }),
		).toEqual([])
		expect(
			parsePlanModules({ metadata: { modules: '[oops' }, name: 'Plus' }),
		).toEqual([])
	})
	it('falls back to the default registry only when the key is absent and the plan is known', () => {
		expect(parsePlanModules({ metadata: {}, name: 'Base' })).toEqual(
			defaultPlanModules('base'),
		)
		expect(parsePlanModules({ metadata: null, name: 'Plus' })).toEqual([
			...MODULE_KEYS,
		])
		expect(parsePlanModules({ metadata: {}, name: 'Enterprise' })).toEqual([])
		expect(parsePlanModules({})).toEqual([])
	})
	it('reads the stored JSON back and ignores junk', () => {
		expect(parseStoredPlanModules('["loyalty","x"]')).toEqual(['loyalty'])
		expect(parseStoredPlanModules(null)).toBeNull()
		expect(parseStoredPlanModules('not json')).toBeNull()
		expect(parseStoredPlanModules('{"a":1}')).toBeNull()
	})
})

describe('resolveModule table', () => {
	const on = { enabled: true, readOnlyUntil: null }
	const off = { enabled: false, readOnlyUntil: null }
	const cases: Array<{
		name: string
		input: Parameters<typeof resolveModule>[0]
		state: ModuleResolution['state']
		source: ModuleResolution['source']
	}> = [
		{
			name: 'Admin override on, plan lacks it',
			input: { override: true, row: null, included: false, now: NOW },
			state: 'on',
			source: 'override_on',
		},
		{
			name: 'Admin override off wins over a plan that includes it',
			input: { override: false, row: on, included: true, now: NOW },
			state: 'off',
			source: 'override_off',
		},
		{
			name: 'only a literal true counts (a string is off)',
			input: { override: 'true', row: on, included: true, now: NOW },
			state: 'off',
			source: 'override_off',
		},
		{
			name: 'plan includes it and the organization switched it on',
			input: { override: null, row: on, included: true, now: NOW },
			state: 'on',
			source: 'plan',
		},
		{
			name: 'plan includes it, not switched on',
			input: { override: null, row: off, included: true, now: NOW },
			state: 'off',
			source: 'switched_off',
		},
		{
			name: 'plan includes it, no row yet',
			input: { override: null, row: null, included: true, now: NOW },
			state: 'off',
			source: 'switched_off',
		},
		{
			name: 'not in plan, the organization cannot switch it on',
			input: { override: null, row: on, included: false, now: NOW },
			state: 'off',
			source: 'not_in_plan',
		},
		{
			name: 'downgraded: readable until readOnlyUntil',
			input: {
				override: null,
				row: { enabled: true, readOnlyUntil: new Date(NOW.getTime() + DAY) },
				included: false,
				now: NOW,
			},
			state: 'read_only',
			source: 'read_only',
		},
		{
			name: 'downgraded: window over, off',
			input: {
				override: null,
				row: { enabled: true, readOnlyUntil: new Date(NOW.getTime() - 1) },
				included: false,
				now: NOW,
			},
			state: 'off',
			source: 'not_in_plan',
		},
		{
			name: 'a window on a module the plan includes again is ignored',
			input: {
				override: null,
				row: { enabled: true, readOnlyUntil: new Date(NOW.getTime() + DAY) },
				included: true,
				now: NOW,
			},
			state: 'on',
			source: 'plan',
		},
	]
	for (const row of cases) {
		it(row.name, () => {
			const result = resolveModule(row.input)
			expect(result.state).toBe(row.state)
			expect(result.source).toBe(row.source)
		})
	}

	it('counts on and read only as in use', () => {
		expect(isModuleInUse(resolveModule(cases[0]!.input))).toBe(true)
		expect(isModuleInUse(resolveModule(cases[7]!.input))).toBe(true)
		expect(isModuleInUse(resolveModule(cases[1]!.input))).toBe(false)
	})
})

describe('comparison table', () => {
	it('lists every module against every plan', () => {
		const table = buildComparisonTable([plus, base])
		expect(table.plans.map((p) => p.slug)).toEqual(['base', 'plus'])
		expect(table.rows.map((r) => r.key)).toEqual([...MODULE_KEYS])
		const printShop = table.rows.find((r) => r.key === 'print_shop')!
		expect(printShop.included).toEqual({ base: true, plus: true })
		const loyalty = table.rows.find((r) => r.key === 'loyalty')!
		expect(loyalty.included).toEqual({ base: false, plus: true })
	})
})

describe('upgrade targets and locks', () => {
	it('names the lowest plan above the current one that includes the module', () => {
		expect(planIncludingModule([base, plus], 'loyalty')?.slug).toBe('plus')
		expect(planIncludingModule([base, plus], 'print_shop', null)?.slug).toBe(
			'base',
		)
		expect(planIncludingModule([base, plus], 'print_shop', 'base')?.slug).toBe(
			'plus',
		)
		expect(planIncludingModule([base, plus], 'loyalty', 'plus')).toBeNull()
	})

	const offResolution: ModuleResolution = {
		state: 'off',
		source: 'not_in_plan',
		readOnlyUntil: null,
	}

	it('locks modules on the next plan up and hides the rest', () => {
		// Without a plan the next plan up is Base: only Base modules are locked.
		const locks = computeModuleLocks({
			plans: [base, plus],
			currentSlug: null,
			effectiveModules: [],
			resolutions: {},
		})
		expect(locks.map((l) => l.key)).toEqual(['print_shop'])
		expect(locks.every((l) => l.planSlug === 'base')).toBe(true)
	})

	it('on Base, the Plus-only modules are locked and name Plus', () => {
		const locks = computeModuleLocks({
			plans: [base, plus],
			currentSlug: 'base',
			effectiveModules: base.modules,
			resolutions: {},
		})
		expect(locks.map((l) => l.key)).toEqual(['staffing', 'loyalty'])
		expect(locks[0]).toMatchObject({ planSlug: 'plus', planName: 'Plus' })
	})

	it('shows nothing on the top plan', () => {
		expect(
			computeModuleLocks({
				plans: [base, plus],
				currentSlug: 'plus',
				effectiveModules: plus.modules,
				resolutions: {},
			}),
		).toEqual([])
	})

	it('shows no lock until the plans have loaded', () => {
		expect(
			computeModuleLocks({
				plans: null,
				currentSlug: 'base',
				effectiveModules: base.modules,
				resolutions: {},
			}),
		).toEqual([])
	})

	it('never locks a module that is in use, read only, or switched off by Admin', () => {
		const resolutions: Partial<Record<ModuleKey, ModuleResolution>> = {
			loyalty: { state: 'on', source: 'override_on', readOnlyUntil: null },
			staffing: {
				state: 'read_only',
				source: 'read_only',
				readOnlyUntil: new Date(NOW.getTime() + DAY),
			},
			print_shop: { state: 'off', source: 'override_off', readOnlyUntil: null },
		}
		const lock = (r: Partial<Record<ModuleKey, ModuleResolution>>) =>
			computeModuleLocks({
				plans: [base, plus],
				currentSlug: 'base',
				effectiveModules: base.modules,
				resolutions: r,
			}).map((l) => l.key)
		expect(lock(resolutions)).toEqual([])
		// A module that is merely off stays locked.
		expect(lock({ ...resolutions, staffing: offResolution })).toEqual([
			'staffing',
		])
	})

	it('does not lock what a trial already includes', () => {
		expect(
			computeModuleLocks({
				plans: [base, plus],
				currentSlug: null,
				effectiveModules: plus.modules,
				resolutions: {},
			}),
		).toEqual([])
	})
})

describe('modulesLostByPlanChange', () => {
	it('lists modules the old plan had and the new one lacks', () => {
		expect(
			modulesLostByPlanChange(['loyalty', 'print_shop'], ['print_shop']),
		).toEqual(['loyalty'])
	})
	it('never starts a window from a plan that was never recorded', () => {
		expect(modulesLostByPlanChange(null, [])).toEqual([])
	})
	it('starts a window for everything when the plan ends', () => {
		expect(modulesLostByPlanChange(['loyalty', 'staffing'], [])).toEqual([
			'loyalty',
			'staffing',
		])
	})
})
