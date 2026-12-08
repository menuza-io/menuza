import { MODULES } from '@repo/common/modules'
import { describe, expect, it } from 'vitest'
import { MODULE_COPY, MODULE_PATHS, SUB_FEATURE_COPY } from './module-copy.ts'

describe('module copy (#127)', () => {
	it('has App copy and a path for every registered module and sub-feature', () => {
		for (const module of MODULES) {
			expect(MODULE_COPY[module.key]).toBeTruthy()
			expect(MODULE_PATHS[module.key]).toBeTruthy()
			for (const sub of module.subFeatures) {
				expect(SUB_FEATURE_COPY[sub.flag]).toBeTruthy()
			}
		}
		const registered = new Set(
			MODULES.flatMap((m) => m.subFeatures.map((s) => s.flag)),
		)
		for (const flag of Object.keys(SUB_FEATURE_COPY)) {
			expect(registered.has(flag)).toBe(true)
		}
	})

	it('the translated copy says what the registry says in English', () => {
		for (const module of MODULES) {
			expect(MODULE_COPY[module.key].label.message).toBe(module.label)
			expect(MODULE_COPY[module.key].description.message).toBe(
				module.description,
			)
			for (const sub of module.subFeatures) {
				expect(SUB_FEATURE_COPY[sub.flag]!.label.message).toBe(sub.label)
				expect(SUB_FEATURE_COPY[sub.flag]!.description.message).toBe(
					sub.description,
				)
			}
		}
	})
})
