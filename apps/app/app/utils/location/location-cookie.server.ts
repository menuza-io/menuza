import { createCookie } from 'react-router'

export const selectedLocationCookie = createCookie('selected-location', {
	maxAge: 31_536_000, // 1 year
	sameSite: 'lax',
	path: '/',
	httpOnly: false,
})

type LocationCookieData = Record<string, string> // { [`${userId}:${orgSlug}`]: locationId }, per member and organization

export async function getSelectedLocation(
	request: Request,
	key: string,
): Promise<string> {
	const cookieHeader = request.headers.get('Cookie')
	const data: LocationCookieData =
		(await selectedLocationCookie.parse(cookieHeader)) || {}
	return data[key] || 'all'
}

export async function setSelectedLocation(
	request: Request,
	key: string,
	locationId: string,
): Promise<string> {
	const cookieHeader = request.headers.get('Cookie')
	const data: LocationCookieData =
		(await selectedLocationCookie.parse(cookieHeader)) || {}
	data[key] = locationId || 'all'
	return await selectedLocationCookie.serialize(data)
}
