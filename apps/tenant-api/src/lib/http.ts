/**
 * Reads a request body as text but never more than `maxBytes`. The stream is
 * counted and cancelled at the cap, because a chunked body carries no
 * `content-length` and this runs before a signature is checked. Returns null
 * when the body is larger than the cap.
 */
export async function readCappedRequestText(
	request: Request,
	maxBytes: number,
): Promise<string | null> {
	const declared = Number(request.headers.get('content-length') ?? '')
	if (Number.isFinite(declared) && declared > maxBytes) return null
	if (!request.body) return ''
	const reader = request.body.getReader()
	const chunks: Uint8Array[] = []
	let total = 0
	for (;;) {
		const { done, value } = await reader.read()
		if (done) break
		total += value.byteLength
		if (total > maxBytes) {
			await reader.cancel().catch(() => undefined)
			return null
		}
		chunks.push(value)
	}
	const bytes = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.byteLength
	}
	return new TextDecoder().decode(bytes)
}
