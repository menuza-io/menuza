import { msg } from '@lingui/macro'
import {
	type LoyaltyAdjustmentReason,
	type LoyaltyErrorCode,
	type LoyaltyLedgerType,
	type LoyaltyRedemptionState,
} from '@repo/common/loyalty'

export const REASON_LABELS = {
	goodwill: msg`Goodwill`,
	correction: msg`Correction`,
	promotion: msg`Promotion`,
	other: msg`Other`,
} as const satisfies Record<LoyaltyAdjustmentReason, unknown>

export const ERROR_MESSAGES = {
	program_inactive: msg`The program is paused. Turn it on before changing balances.`,
	insufficient_balance: msg`That would take the balance below zero.`,
	balance_limit: msg`That would take the balance above the limit.`,
	idempotency_conflict: msg`This change was already used for something else. Close the window and try again.`,
	customer_not_found: msg`This customer no longer exists.`,
	unknown_source: msg`That source of points is not set up.`,
	source_event_not_found: msg`That event could not be found.`,
	source_event_open: msg`That event is not finished yet.`,
	already_welcomed: msg`This customer already received the welcome bonus.`,
	welcome_off: msg`Set welcome bonus points above zero and save the program first.`,
	reward_not_found: msg`That reward no longer exists.`,
	reward_archived: msg`That reward is archived and cannot be redeemed.`,
	reward_limit: msg`The catalog is full. Archived rewards still count toward the limit.`,
	redemption_not_found: msg`That redemption no longer exists.`,
	redemption_decided: msg`This redemption was already decided. Reload to see its state.`,
	too_many_holds: msg`This customer has too many redemptions on hold. Confirm or cancel some first.`,
	referral_off: msg`Referrals are off.`,
	referral_code_invalid: msg`That referral code is not valid.`,
	referral_self: msg`A customer cannot use their own referral code.`,
	referral_already_claimed: msg`This customer already used a referral code.`,
	referral_not_new: msg`Referral codes only work before a customer first earns.`,
	promotion_not_found: msg`That promotion no longer exists.`,
	promotion_limit: msg`The promotion list is full. Delete one you no longer need first.`,
} as const satisfies Record<LoyaltyErrorCode, unknown>

export const TYPE_LABELS = {
	adjustment: msg`Adjustment`,
	earn: msg`Earned`,
	welcome: msg`Welcome bonus`,
	redeem_hold: msg`Reward (held)`,
	redeem_release: msg`Reward cancelled`,
	expire: msg`Expired`,
	referral: msg`Referral bonus`,
	promotion: msg`Promotion bonus`,
} as const satisfies Record<LoyaltyLedgerType, unknown>

export const REDEMPTION_STATE_LABELS = {
	held: msg`Held`,
	confirmed: msg`Confirmed`,
	cancelled: msg`Cancelled`,
} as const satisfies Record<LoyaltyRedemptionState, unknown>
