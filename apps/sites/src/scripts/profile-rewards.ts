import {
	type LoyaltyWallet,
	type LoyaltyWalletEntry,
	type LoyaltyWalletReferral,
	type LoyaltyWalletReward,
} from '@repo/common/loyalty'
import {
	getAccessTokenClaims,
	TenantApiUnavailableError,
} from '~/lib/client-auth'
import { browserLocaleHref } from '~/lib/locale'
import {
	cancelClaim,
	captureReferralCode,
	claimReferral,
	claimReward,
	cleanReferralCode,
	forgetReferralCode,
	loadReferral,
	referralCodeIsStored,
	referralErrorKey,
	createClaimKeys,
	formatPoints,
	isDefinitive,
	loadHistory,
	loadRewards,
	loadWallet,
	fillTemplate,
	formatDay,
	formatMultiplier,
	mergeEntries,
	walletErrorKey,
	type WalletResult,
} from '~/lib/loyalty-wallet'

type Labels = Record<string, string>

const rowClass =
	'flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between'
const buttonClass =
	'focus-ring inline-flex min-h-11 items-center justify-center rounded-[var(--radius)] border border-border bg-background px-4 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50'
const primaryButtonClass = 'btn-cta text-sm disabled:opacity-50'

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className: string,
	text?: string,
) {
	const node = document.createElement(tag)
	if (className) node.className = className
	if (text !== undefined) node.textContent = text
	return node
}

export function initProfileRewardsPage() {
	const root = document.getElementById('profile-rewards-root')
	if (!root) return
	let labels: Labels = {}
	try {
		labels = JSON.parse(root.dataset.labels || '{}') as Labels
	} catch {
		labels = {}
	}
	const t = (key: string) => labels[key] ?? key
	const locale = document.documentElement.lang || 'en'
	const num = (value: number) => formatPoints(value, locale)

	const loading = document.getElementById('loyalty-loading')
	const content = document.getElementById('loyalty-content')
	const unavailable = document.getElementById('loyalty-unavailable')
	const status = document.getElementById('loyalty-status')
	const balanceEl = document.getElementById('loyalty-balance')
	const standingEl = document.getElementById('loyalty-standing')
	const heldSection = document.getElementById('loyalty-held-section')
	const heldList = document.getElementById('loyalty-held')
	const rewardsList = document.getElementById('loyalty-rewards')
	const historyList = document.getElementById('loyalty-history')
	const moreButton = document.getElementById(
		'loyalty-history-more',
	) as HTMLButtonElement | null
	if (
		!loading ||
		!content ||
		!unavailable ||
		!status ||
		!balanceEl ||
		!heldSection ||
		!heldList ||
		!rewardsList ||
		!historyList ||
		!moreButton
	) {
		return
	}

	// A share link's code is kept before anything can send the visitor to sign in.
	const referralStore =
		typeof sessionStorage === 'undefined' ? null : sessionStorage
	const linkedCode = captureReferralCode(window.location.search, referralStore)
	// The code is kept for this tab; drop it from the address bar so it does not
	// travel in history, screenshots or a Referer header.
	// Only when the store really kept it: otherwise the link is the only copy.
	if (
		linkedCode &&
		new URLSearchParams(window.location.search).has('ref') &&
		referralCodeIsStored(referralStore, linkedCode)
	) {
		try {
			const clean = new URL(window.location.href)
			clean.searchParams.delete('ref')
			window.history.replaceState(window.history.state, '', clean.toString())
		} catch {
			// Not critical.
		}
	}

	const claims = getAccessTokenClaims()
	const keys = createClaimKeys(
		undefined,
		typeof sessionStorage === 'undefined' ? null : sessionStorage,
		`${claims?.orgId ?? ''}:${claims?.customerId ?? ''}`,
	)
	let wallet: LoyaltyWallet | null = null
	let rewards: LoyaltyWalletReward[] = []
	let entries: LoyaltyWalletEntry[] = []
	let historyTotal = 0
	let historyPage = 1
	let busy = false

	const unit = () =>
		wallet?.program.unitLabel === 'stars' ? t('unitStars') : t('unitPoints')

	function say(message: string, kind: 'ok' | 'error') {
		status!.textContent = message
		status!.className =
			kind === 'ok'
				? 'rounded-md border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700 dark:text-emerald-400'
				: 'rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive'
	}
	function clearSay() {
		// Always rendered, so screen readers reliably announce the next message.
		status!.textContent = ''
		status!.className = 'sr-only'
	}

	function goToSignIn() {
		window.location.replace(browserLocaleHref('/login'))
	}

	/** Returns true when the result was handled and the caller should stop. */
	function handleTerminal(result: WalletResult<unknown>): boolean {
		if (result.kind === 'signed_out') {
			goToSignIn()
			return true
		}
		if (result.kind === 'unavailable') {
			loading!.classList.add('hidden')
			content!.classList.add('hidden')
			unavailable!.classList.remove('hidden')
			return true
		}
		return false
	}

	function describeError(result: WalletResult<unknown>) {
		const code = result.kind === 'error' ? result.code : null
		return t(`error_${walletErrorKey(code)}`)
	}

	function renderStanding() {
		const box = standingEl
		if (!box || !wallet) return
		const lines: string[] = []
		const tier = wallet.tier
		if (tier?.current) {
			lines.push(fillTemplate(t('tierCurrent'), { tier: tier.current.name }))
			if (tier.current.multiplierBp > 10_000) {
				lines.push(
					fillTemplate(t('tierBonus'), {
						multiplier: formatMultiplier(tier.current.multiplierBp, locale),
						unit: unit(),
					}),
				)
			}
		}
		if (tier?.next) {
			lines.push(
				fillTemplate(t('tierNext'), {
					count: num(tier.next.pointsToGo),
					unit: unit(),
					tier: tier.next.name,
				}),
			)
		}
		const expiry = wallet.expiry
		if (expiry) {
			lines.push(
				fillTemplate(t('expiryRule'), {
					unit: unit(),
					months: num(expiry.months),
				}),
			)
			if (expiry.nextExpiryAt !== null && expiry.nextExpiryPoints > 0) {
				lines.push(
					fillTemplate(t('expiryNext'), {
						count: num(expiry.nextExpiryPoints),
						unit: unit(),
						date: formatDay(expiry.nextExpiryAt, locale),
					}),
				)
			}
		}
		box.replaceChildren(...lines.map((line) => el('p', '', line)))
	}

	function renderBalance() {
		if (!wallet) return
		balanceEl!.textContent = `${num(wallet.balance)} ${unit()}`
		renderStanding()
	}

	function renderHeld() {
		const held = (wallet?.redemptions ?? []).filter((r) => r.state === 'held')
		heldSection!.classList.toggle('hidden', held.length === 0)
		heldList!.replaceChildren()
		for (const redemption of held) {
			const item = el('li', rowClass)
			const info = el('div', 'min-w-0 space-y-1')
			const name = el('p', 'font-medium text-foreground', redemption.rewardName)
			const meta = el(
				'p',
				'text-xs text-muted-foreground',
				`${num(redemption.points)} ${unit()} · ${t('waiting')}`,
			)
			info.append(name, meta)
			if (redemption.initiator !== 'member') {
				// Placed by staff: shown, but only staff can release it.
				item.append(info)
				heldList!.appendChild(item)
				continue
			}
			const cancel = el('button', buttonClass, t('cancelClaim'))
			cancel.type = 'button'
			cancel.dataset.focusKey = `cancel:${redemption.id}`
			cancel.setAttribute('aria-disabled', String(busy))
			name.id = `held-${redemption.id}`
			cancel.setAttribute('aria-describedby', name.id)
			cancel.addEventListener('click', () => void onCancel(redemption.id))
			item.append(info, cancel)
			heldList!.appendChild(item)
		}
	}

	function renderRewards() {
		rewardsList!.replaceChildren()
		if (rewards.length === 0) {
			rewardsList!.appendChild(
				el(
					'li',
					'px-4 py-8 text-center text-sm text-muted-foreground',
					t('noRewards'),
				),
			)
			return
		}
		const balance = wallet?.balance ?? 0
		const active = wallet?.program.status === 'active'
		for (const reward of rewards) {
			const item = el('li', rowClass)
			const info = el('div', 'min-w-0 space-y-1')
			const name = el('p', 'font-medium text-foreground', reward.name)
			name.id = `reward-${reward.id}`
			info.appendChild(name)
			if (reward.description) {
				info.appendChild(
					el('p', 'text-sm text-muted-foreground', reward.description),
				)
			}
			const affordable = balance >= reward.pointsCost
			info.appendChild(
				el(
					'p',
					'text-xs tabular-nums text-muted-foreground',
					`${num(reward.pointsCost)} ${unit()}${
						active && !affordable ? ` · ${t('notEnough')}` : ''
					}`,
				),
			)
			const claim = el('button', primaryButtonClass, t('claim'))
			claim.type = 'button'
			claim.disabled = !active || !affordable
			claim.dataset.focusKey = `claim:${reward.id}`
			claim.setAttribute('aria-disabled', String(busy))
			claim.setAttribute('aria-describedby', name.id)
			claim.addEventListener('click', () => void onClaim(reward.id))
			item.append(info, claim)
			rewardsList!.appendChild(item)
		}
	}

	function entryLabel(entry: LoyaltyWalletEntry) {
		switch (entry.type) {
			case 'adjustment':
				return entry.points > 0 ? t('entryAdded') : t('entryRemoved')
			case 'earn':
				return t('entryEarn')
			case 'welcome':
				return t('entryWelcome')
			case 'redeem_hold':
				return t('entryHold')
			case 'redeem_release':
				return t('entryRelease')
			case 'expire':
				return t('entryExpire')
			case 'referral':
				return t('entryReferral')
			case 'promotion':
				return t('entryPromotion')
			default:
				return t('entryOther')
		}
	}

	function renderHistory() {
		historyList!.replaceChildren()
		if (entries.length === 0) {
			historyList!.appendChild(
				el(
					'li',
					'px-4 py-8 text-center text-sm text-muted-foreground',
					t('noActivity'),
				),
			)
		}
		for (const entry of entries) {
			const item = el('li', 'flex items-center justify-between gap-3 px-4 py-3')
			const info = el('div', 'min-w-0 space-y-0.5')
			info.append(
				el('p', 'text-sm font-medium text-foreground', entryLabel(entry)),
				el(
					'p',
					'text-xs text-muted-foreground',
					new Date(entry.createdAt).toLocaleString(locale),
				),
			)
			const sign = entry.points > 0 ? '+' : '−'
			const amount = el(
				'p',
				'shrink-0 text-sm tabular-nums text-foreground',
				`${sign}${num(Math.abs(entry.points))}`,
			)
			item.append(info, amount)
			historyList!.appendChild(item)
		}
		moreButton!.hidden = entries.length >= historyTotal
	}

	let referral: LoyaltyWalletReferral | null = null
	const referralSection = document.getElementById('loyalty-referral-section')
	const referralOffer = document.getElementById('loyalty-referral-offer')
	const referralCode = document.getElementById('loyalty-referral-code')
	const referralCopy = document.getElementById(
		'loyalty-referral-copy',
	) as HTMLButtonElement | null
	const referralStats = document.getElementById('loyalty-referral-stats')
	const referralForm = document.getElementById(
		'loyalty-referral-claim',
	) as HTMLFormElement | null
	const referralInput = document.getElementById(
		'loyalty-referral-input',
	) as HTMLInputElement | null
	const referralApply = document.getElementById(
		'loyalty-referral-apply',
	) as HTMLButtonElement | null
	const referralError = document.getElementById('loyalty-referral-error')
	const referralClaimed = document.getElementById('loyalty-referral-claimed')

	function referralLink(code: string) {
		const url = new URL(window.location.href)
		url.search = ''
		url.hash = ''
		url.searchParams.set('ref', code)
		return url.toString()
	}

	function renderReferral() {
		if (
			!referralSection ||
			!referralOffer ||
			!referralCode ||
			!referralStats ||
			!referralForm ||
			!referralClaimed
		) {
			return
		}
		if (!referral?.enabled || !referral.code) {
			referralSection.classList.add('hidden')
			return
		}
		const values = {
			unit: unit(),
			referrer: num(referral.referrerPoints),
			referee: num(referral.refereePoints),
		}
		const offer =
			referral.referrerPoints > 0 && referral.refereePoints > 0
				? 'referralBoth'
				: referral.referrerPoints > 0
					? 'referralYouOnly'
					: 'referralFriendOnly'
		referralOffer.textContent = fillTemplate(t(offer), values)
		referralCode.textContent = referral.code
		referralStats.textContent = fillTemplate(t('referralStats'), {
			credited: num(referral.credited),
			pending: num(referral.pending),
		})
		referralForm.classList.toggle('hidden', !referral.canClaim)
		if (referral.hasReferrer && !referralClaimed.textContent) {
			referralClaimed.textContent = t('referralAlready')
		}
		referralClaimed.classList.toggle('hidden', !referral.hasReferrer)
		referralSection.classList.remove('hidden')
	}

	function showReferralError(message: string | null) {
		if (!referralError || !referralInput) return
		referralError.textContent = message ?? ''
		referralError.classList.toggle('hidden', !message)
		if (message) {
			referralInput.setAttribute('aria-invalid', 'true')
			referralInput.focus()
		} else {
			referralInput.removeAttribute('aria-invalid')
		}
	}

	referralCopy?.addEventListener('click', () => {
		void (async () => {
			if (!referral?.code) return
			try {
				await navigator.clipboard.writeText(referralLink(referral.code))
				say(t('referralCopied'), 'ok')
			} catch {
				say(t('referralCopyFailed'), 'error')
			}
		})()
	})

	referralForm?.addEventListener('submit', (event) => {
		event.preventDefault()
		void (async () => {
			if (!referralInput || !referralApply || referralApply.disabled) return
			const code = cleanReferralCode(referralInput.value)
			if (code === '') {
				showReferralError(t('referral_invalid'))
				return
			}
			showReferralError(null)
			referralApply.disabled = true
			try {
				const result = await claimReferral(code)
				if (result.kind === 'signed_out') {
					goToSignIn()
					return
				}
				if (result.kind === 'unavailable') {
					referralSection?.classList.add('hidden')
					return
				}
				if (result.kind === 'ok') {
					forgetReferralCode(referralStore)
					referralInput.value = ''
					if (referral) {
						referral = { ...referral, hasReferrer: true, canClaim: false }
					}
					referralClaimed!.textContent =
						result.data.refereePoints > 0
							? fillTemplate(t('referralApplied'), {
									points: num(result.data.refereePoints),
									unit: unit(),
								})
							: t('referralAppliedNoBonus')
					renderReferral()
					return
				}
				// A code the server refused for good is not kept for a later visit.
				if (
					result.status >= 400 &&
					result.status < 500 &&
					result.status !== 429
				) {
					forgetReferralCode(referralStore)
				}
				showReferralError(
					t(`referral_${referralErrorKey(result.status, result.code)}`),
				)
			} catch {
				showReferralError(t('network'))
			} finally {
				referralApply.disabled = false
			}
		})()
	})

	function renderAll() {
		renderBalance()
		renderHeld()
		renderRewards()
		renderHistory()
	}

	/** Busy is exposed with aria-disabled on the existing buttons: they are not rebuilt, so keyboard focus stays where it is. */
	function setBusy(value: boolean) {
		busy = value
		content!.setAttribute('aria-busy', String(value))
		for (const button of content!.querySelectorAll<HTMLButtonElement>(
			'button[data-focus-key]',
		)) {
			button.setAttribute('aria-disabled', String(value))
		}
	}

	/** Re-renders, then puts focus back on the same control, or on the status message when it is gone. */
	function renderAllKeepingFocus() {
		const active = document.activeElement
		const key =
			active instanceof HTMLElement ? active.dataset.focusKey : undefined
		renderAll()
		if (!key) return
		const same = Array.from(
			content!.querySelectorAll<HTMLElement>('[data-focus-key]'),
		).find((node) => node.dataset.focusKey === key)
		if (same) {
			same.focus()
		} else {
			status!.tabIndex = -1
			status!.focus()
		}
	}

	/** Never throws: a failed reload must not replace the result of the claim or cancel that already succeeded. */
	/**
	 * The balance changed but the wallet could not be reloaded: what was about to
	 * expire may no longer be there (a hold uses the oldest points first), so
	 * drop the expiry figures instead of showing a count above the balance.
	 */
	function applySettledBalance(balance: number) {
		if (!wallet) return
		wallet.balance = balance
		wallet.expiry = null
	}

	async function refreshAfterChange(settled: { balance: number } | null) {
		let complete = false
		try {
			const [w, h] = await Promise.all([loadWallet(), loadHistory(1)])
			if (w.kind === 'ok') wallet = w.data
			else if (wallet && settled) applySettledBalance(settled.balance)
			if (h.kind === 'ok') {
				entries = mergeEntries(entries, h.data.entries)
				historyTotal = h.data.total
			}
			complete = w.kind === 'ok' && h.kind === 'ok'
		} catch {
			if (wallet && settled) applySettledBalance(settled.balance)
		}
		renderAllKeepingFocus()
		if (!complete) {
			const done = status!.textContent
			say(done ? `${done} ${t('loadFailed')}` : t('loadFailed'), 'error')
		}
	}

	async function onClaim(rewardId: string) {
		if (busy) return
		clearSay()
		setBusy(true)
		try {
			const result = await claimReward(rewardId, keys.keyFor(rewardId))
			if (isDefinitive(result)) keys.settle(rewardId)
			if (handleTerminal(result)) return
			if (result.kind === 'ok') {
				say(t('claimed'), 'ok')
			} else {
				say(describeError(result), 'error')
			}
			await refreshAfterChange(result.kind === 'ok' ? result.data : null)
		} catch {
			// The key is kept: a retry is the same claim, not a second one.
			say(t('network'), 'error')
		} finally {
			setBusy(false)
		}
	}

	async function onCancel(redemptionId: string) {
		if (busy) return
		clearSay()
		setBusy(true)
		try {
			const result = await cancelClaim(redemptionId)
			if (handleTerminal(result)) return
			if (result.kind === 'ok') {
				say(t('cancelled'), 'ok')
			} else {
				say(describeError(result), 'error')
			}
			await refreshAfterChange(result.kind === 'ok' ? result.data : null)
		} catch {
			say(t('network'), 'error')
		} finally {
			setBusy(false)
		}
	}

	moreButton.addEventListener('click', () => {
		void (async () => {
			moreButton.disabled = true
			try {
				const result = await loadHistory(historyPage + 1)
				if (handleTerminal(result)) return
				if (result.kind === 'ok') {
					historyPage += 1
					historyTotal = result.data.total
					entries = mergeEntries(entries, result.data.entries)
					renderHistory()
				} else {
					say(describeError(result), 'error')
				}
			} catch {
				say(t('network'), 'error')
			} finally {
				moreButton.disabled = false
			}
		})()
	})

	void (async () => {
		try {
			const [w, r, h] = await Promise.all([
				loadWallet(),
				loadRewards(),
				loadHistory(1),
			])
			for (const result of [w, r, h]) {
				if (handleTerminal(result)) return
			}
			if (w.kind !== 'ok' || r.kind !== 'ok' || h.kind !== 'ok') {
				loading.classList.add('hidden')
				content.classList.remove('hidden')
				say(t('loadFailed'), 'error')
				return
			}
			wallet = w.data
			rewards = r.data
			entries = h.data.entries
			historyTotal = h.data.total
			renderAll()
			loading.classList.add('hidden')
			content.classList.remove('hidden')
			// The referral card is extra and loads on its own: a slow or failed
			// request never keeps the balance or the rewards from showing.
			void (async () => {
				try {
					const ref = await loadReferral()
					if (ref.kind !== 'ok') return
					referral = ref.data
					renderReferral()
					if (referral.canClaim && linkedCode && referralInput) {
						referralInput.value = linkedCode
					}
				} catch {
					referral = null
				}
			})()
		} catch (error) {
			loading.classList.add('hidden')
			content.classList.remove('hidden')
			say(
				error instanceof TenantApiUnavailableError
					? t('loadFailed')
					: t('network'),
				'error',
			)
		}
	})()
}

if (document.getElementById('profile-rewards-root')) {
	initProfileRewardsPage()
}
