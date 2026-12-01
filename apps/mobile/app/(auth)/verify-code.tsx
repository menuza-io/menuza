import { zodResolver } from '@hookform/resolvers/zod'
import { Trans, useLingui } from '@lingui/react/macro'
import { useLocalSearchParams, router } from 'expo-router'
import React, { useState } from 'react'
import { useForm, Controller } from 'react-hook-form'
import {
	View,
	Text,
	ScrollView,
	TouchableOpacity,
	Alert,
	TextInput,
} from 'react-native'
import { z } from 'zod'
import { Screen, Button, ErrorText, LoadingOverlay } from '../../components/ui'
import { AuthFlowError } from '../../lib/auth/recovery'
import { useResendCode, verifyCode } from '../../lib/auth/use-account-recovery'
import { useFailureMessage } from '../../lib/auth/use-failure-message'
import {
	triggerSuccessHaptic,
	triggerErrorHaptic,
} from '../../lib/haptics/haptic-utils'
import { dismissKeyboard } from '../../lib/keyboard/keyboard-utils'
import { navigateToSignIn } from '../../lib/navigation'

const VerifyCodeSchema = z.object({
	code: z
		.string()
		.min(6, 'Code must be 6 characters')
		.max(6, 'Code must be 6 characters')
		.regex(/^[A-Za-z0-9]{6}$/, 'Code must contain only letters and numbers'),
})

type VerifyCodeFormData = z.infer<typeof VerifyCodeSchema>

export default function VerifyCodeScreen() {
	const { t } = useLingui()
	const { email, redirectTo } = useLocalSearchParams<{
		email?: string
		type?: string
		redirectTo?: string
	}>()

	const failureMessage = useFailureMessage()
	// A wrong or expired code stays on this screen with a message; only a
	// success from the server moves on (#346).
	const [isLoading, setIsLoading] = useState(false)
	const [failure, setFailure] = useState<AuthFlowError | null>(null)
	const resendState = useResendCode('onboarding')
	const [resent, setResent] = useState(false)
	const { secondsLeft } = resendState

	const {
		control,
		handleSubmit,
		formState: { errors },
		reset,
		watch,
	} = useForm<VerifyCodeFormData>({
		resolver: zodResolver(VerifyCodeSchema),
		mode: 'onChange',
		defaultValues: {
			code: '',
		},
	})

	const codeValue = watch('code')

	// Auto-submit when code is complete (disabled for debugging)
	// useEffect(() => {
	//   if (codeValue && codeValue.length === 6) {
	//     handleSubmit(onSubmit)()
	//   }
	// }, [codeValue, handleSubmit])

	const onSubmit = async (data: VerifyCodeFormData) => {
		if (!email) {
			Alert.alert(t`Error`, t`No email address provided for verification.`)
			return
		}

		try {
			// Dismiss keyboard before submitting
			dismissKeyboard()
			setIsLoading(true)
			setFailure(null)

			await verifyCode({
				code: data.code,
				type: 'onboarding',
				target: email,
				redirectTo,
			})

			// Show success haptic feedback
			await triggerSuccessHaptic()

			// Navigate to onboarding screen with verification token
			router.push({
				pathname: '/(auth)/onboarding',
				params: {
					email,
					verified: 'true', // Flag to indicate email was verified
					...(redirectTo && { redirectTo }),
				},
			})
		} catch (error) {
			setFailure(
				error instanceof AuthFlowError
					? error
					: new AuthFlowError('unavailable'),
			)
			// Trigger error haptic feedback
			await triggerErrorHaptic()
		} finally {
			setIsLoading(false)
		}
	}

	const handleResendCode = async () => {
		if (!email) {
			Alert.alert(t`Error`, t`No email address provided for resending code.`)
			return
		}
		const sent = await resendState.resend(email)
		if (sent) {
			setFailure(null)
			reset()
			setResent(true)
		}
	}

	const handleBackToSignUp = () => {
		router.back()
	}

	const handleGoToSignIn = () => {
		navigateToSignIn(redirectTo)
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
						<Trans>Enter verification code</Trans>
					</Text>
					<Text className="text-muted-foreground text-center text-base leading-6">
						{email
							? t`We've sent a 6-character code to ${email}. Enter it below to verify your account.`
							: t`Enter the 6-character verification code sent to your email.`}
					</Text>
				</View>

				{/* Content */}
				<View className="flex-1">
					<View className="gap-5">
						<Controller
							control={control}
							name="code"
							render={({ field: { onChange, value } }) => (
								<View className="mb-2 items-center">
									<Text className="text-foreground mb-3 text-center text-base">
										<Trans>Enter 6-character code:</Trans>
									</Text>
									<TextInput
										className={`bg-background text-foreground h-16 w-full rounded-xl border-2 text-center text-2xl tracking-widest ${
											errors.code
												? 'border-destructive bg-destructive/5'
												: isLoading
													? 'bg-muted text-muted-foreground'
													: 'border-border'
										}`}
										value={value}
										onChangeText={(text) => {
											// Allow alphanumeric characters and limit to 6 characters
											const code = text
												.replace(/[^A-Za-z0-9]/g, '')
												.slice(0, 6)
												.toUpperCase()
											onChange(code)
										}}
										placeholder={t`ABC123`}
										keyboardType="default"
										maxLength={6}
										editable={!isLoading}
										autoFocus={true}
										selectTextOnFocus={true}
										returnKeyType="done"
										accessibilityLabel={t`Verification code`}
										onSubmitEditing={() => {
											if (value.length === 6) {
												void handleSubmit(onSubmit)()
											}
										}}
									/>
								</View>
							)}
						/>

						{errors.code && (
							<ErrorText className="mt-2 text-center">
								{errors.code.message}
							</ErrorText>
						)}

						{failure && (
							<ErrorText className="mt-2 text-center">
								{failureMessage(failure)}
							</ErrorText>
						)}

						{resent && !failure && !resendState.error ? (
							<Text className="text-muted-foreground mt-2 text-center text-sm">
								<Trans>We've sent a new code to your email.</Trans>
							</Text>
						) : null}

						{resendState.error ? (
							<ErrorText className="mt-2 text-center">
								{failureMessage(resendState.error)}
							</ErrorText>
						) : null}

						<View className="mt-6 items-center gap-4">
							<Button
								onPress={() => handleSubmit(onSubmit)()}
								disabled={isLoading || !codeValue || codeValue.length !== 6}
								className="w-full"
							>
								{isLoading ? t`Verifying...` : t`Verify Code`}
							</Button>

							<Text className="text-muted-foreground text-center text-sm leading-5">
								<Trans>
									Didn't receive the code? Check your spam folder or request a
									new one.
								</Trans>
							</Text>

							<Button
								onPress={handleResendCode}
								variant="outline"
								className="w-full"
								disabled={!resendState.canResend}
							>
								{resendState.isSending
									? t`Sending...`
									: resendState.secondsLeft > 0
										? t`Resend code in ${secondsLeft}s`
										: t`Resend code`}
							</Button>
						</View>
					</View>
				</View>

				{/* Footer */}
				<View className="mt-auto flex-row items-center justify-center gap-2 pt-8">
					<TouchableOpacity
						onPress={handleBackToSignUp}
						accessibilityRole="link"
					>
						<Text className="text-primary text-base">
							<Trans>Back to sign up</Trans>
						</Text>
					</TouchableOpacity>

					<Text className="text-muted-foreground text-base">•</Text>

					<TouchableOpacity onPress={handleGoToSignIn} accessibilityRole="link">
						<Text className="text-primary text-base">
							<Trans>Already have an account?</Trans>
						</Text>
					</TouchableOpacity>
				</View>
			</ScrollView>

			{isLoading && (
				<LoadingOverlay visible={isLoading} message={t`Verifying code...`} />
			)}
		</Screen>
	)
}
