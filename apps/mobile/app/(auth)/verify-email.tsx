import { Trans, useLingui } from '@lingui/react/macro'
import { router, useLocalSearchParams } from 'expo-router'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { View, Text, ScrollView, TouchableOpacity } from 'react-native'
import { Screen, Button, ErrorText } from '../../components/ui'
import { AuthFlowError } from '../../lib/auth/recovery'
import { useResendCode, verifyCode } from '../../lib/auth/use-account-recovery'
import { useFailureMessage } from '../../lib/auth/use-failure-message'
import { navigateToSignIn } from '../../lib/navigation'

/**
 * Opened from the sign-up email's link (`verify-email?token=<code>&email=...`)
 * or after sign-up. With a code and an address it checks the code with the
 * server (the same endpoint as the code screen) and only a real success moves
 * on to finishing the account; a wrong or expired code shows what happened and
 * the account stays unverified. "Resend" sends a new code, once a minute.
 */
export default function VerifyEmailScreen() {
	const { t } = useLingui()
	const { token, email, redirectTo } = useLocalSearchParams<{
		token?: string
		email?: string
		redirectTo?: string
	}>()
	const failureMessage = useFailureMessage()
	const resendState = useResendCode('onboarding')
	const { secondsLeft } = resendState

	const [isVerifying, setIsVerifying] = useState(false)
	const [failure, setFailure] = useState<AuthFlowError | null>(null)
	const [resent, setResent] = useState(false)
	const attempted = useRef<string | null>(null)

	const handleVerifyEmail = useCallback(
		async (code: string, address: string) => {
			setIsVerifying(true)
			setFailure(null)
			try {
				await verifyCode({
					code: code.trim().toUpperCase(),
					type: 'onboarding',
					target: address,
					redirectTo,
				})
				// The address is proven: finish the account.
				router.push({
					pathname: '/(auth)/onboarding',
					params: {
						email: address,
						verified: 'true',
						...(redirectTo && { redirectTo }),
					},
				})
			} catch (error) {
				setFailure(
					error instanceof AuthFlowError
						? error
						: new AuthFlowError('unavailable'),
				)
			} finally {
				setIsVerifying(false)
			}
		},
		[redirectTo],
	)

	useEffect(() => {
		// A code in the link is tried once; a failed try is not repeated on its own.
		if (!token || !email || attempted.current === `${email}:${token}`) return
		attempted.current = `${email}:${token}`
		void handleVerifyEmail(token, email)
	}, [token, email, handleVerifyEmail])

	const handleResendVerification = async () => {
		if (!email) return
		const sent = await resendState.resend(email)
		if (sent) {
			setFailure(null)
			setResent(true)
		}
	}

	const handleEnterCode = () => {
		router.push({
			pathname: '/(auth)/verify-code',
			params: { ...(email && { email }), ...(redirectTo && { redirectTo }) },
		})
	}

	const handleBackToSignIn = () => {
		navigateToSignIn(redirectTo)
	}

	if (isVerifying) {
		return (
			<Screen className="bg-background">
				<View className="flex-1 items-center justify-center px-6">
					<View className="items-center py-5" testID="verify-email-checking">
						<Text className="text-foreground mb-3 text-center text-3xl font-bold">
							<Trans>Verifying your email...</Trans>
						</Text>
						<Text className="text-muted-foreground text-center text-base leading-6">
							<Trans>Please wait while we verify your email address.</Trans>
						</Text>
					</View>
				</View>
			</Screen>
		)
	}

	return (
		<Screen className="bg-background">
			<ScrollView
				contentContainerClassName="grow px-6 pt-16 pb-10"
				showsVerticalScrollIndicator={false}
			>
				{/* Header */}
				<View className="mb-10 items-center">
					<Text className="text-foreground mb-3 text-center text-3xl font-bold">
						<Trans>Verify your email</Trans>
					</Text>
					<Text className="text-muted-foreground text-center text-base leading-6">
						{email
							? t`We've sent a verification code to ${email}. Open the link in the email, or enter the code.`
							: t`Check your email for a verification link to complete your account setup.`}
					</Text>
				</View>

				{/* Content */}
				<View className="flex-1">
					{failure ? (
						<ErrorText className="mb-4 text-center">
							{failureMessage(failure)}
						</ErrorText>
					) : null}
					{resendState.error ? (
						<ErrorText className="mb-4 text-center">
							{failureMessage(resendState.error)}
						</ErrorText>
					) : null}
					{resent && !failure && !resendState.error ? (
						<Text className="text-muted-foreground mb-4 text-center text-sm">
							<Trans>We've sent a new code to your email.</Trans>
						</Text>
					) : null}

					<View className="items-center gap-4">
						{email ? (
							<Button onPress={handleEnterCode} className="w-full">
								<Trans>Enter the code</Trans>
							</Button>
						) : null}

						<Text className="text-muted-foreground text-center text-sm leading-5">
							<Trans>
								Didn't receive the email? Check your spam folder or request a
								new one.
							</Trans>
						</Text>

						{email ? (
							<Button
								onPress={handleResendVerification}
								variant="outline"
								className="mt-2 w-full"
								disabled={!resendState.canResend}
							>
								{resendState.isSending
									? t`Sending...`
									: secondsLeft > 0
										? t`Resend verification email in ${secondsLeft}s`
										: t`Resend verification email`}
							</Button>
						) : null}
					</View>
				</View>

				{/* Footer */}
				<View className="mt-auto items-center pt-8">
					<TouchableOpacity
						onPress={handleBackToSignIn}
						accessibilityRole="link"
					>
						<Text className="text-primary text-base">
							<Trans>Back to sign in</Trans>
						</Text>
					</TouchableOpacity>
				</View>
			</ScrollView>
		</Screen>
	)
}
