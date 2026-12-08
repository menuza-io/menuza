/**
 * The Labs preview whose page the visitor is on (#322), longest path first.
 * `path` is relative to the organization (`staff/schedule`).
 */
export function previewForPath<T extends { path: string }>(
	previews: readonly T[],
	orgSlug: string,
	pathname: string,
): T | null {
	const base = `/${orgSlug}/`
	return (
		[...previews]
			.sort((a, b) => b.path.length - a.path.length)
			.find((preview) => {
				const target = `${base}${preview.path}`
				return pathname === target || pathname.startsWith(`${target}/`)
			}) ?? null
	)
}
