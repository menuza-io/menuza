import { zodResolver } from '@hookform/resolvers/zod'
import { Trans, useLingui } from '@lingui/react/macro'
import { useLocalSearchParams } from 'expo-router'
import React from 'react'
import { useForm, Controller } from 'react-hook-form'
import { View, Text, ScrollView, TouchableOpacity } from 'react-native'
import { z } from 'zod'
import { Screen, Input, Button, ErrorText } from '../../components/ui'
import { useForgotPassword } from '../../lib/auth/use-account-recovery'
import { useFailureMessage } from '../../lib/auth/use-failure-message'
import { navigateToSignIn } from '../../lib/navigation'

type ForgotPasswordFormData = { email: string }

export default function ForgotPasswordScreen() {
	const { t } = useLingui()
	const { redirectTo } = useLocalSearchParams<{
		redirectTo?: string
	}>()
	const failureMessage = useFailureMessage()
	const {
		request,
		isSending,
		error,
		requestedFor,
		secondsLeft,
		canSend,
		reset,
	} = useForgotPassword()

	const ForgotPasswordSchema = React.useMemo(
		() =>
			z.object({
				email: z.string().email(t`Please enter a valid email address`),
			}),
		[t],
	)

	const {
		control,
		handleSubmit,
		formState: { errors, isValid },
	} = useForm<ForgotPasswordFormData>({
		resolver: zodResolver(ForgotPasswordSchema),
		mode: 'onBlur',
		defaultValues: {
			email: '',
		},
	})

	const onSubmit = async (data: ForgotPasswordFormData) => {
		await request(data.email.trim())
	}

	const handleBackToSignIn = () => {
		navigateToSignIn(redirectTo)
	}

	return (
		<Screen className="bg-background">
			<ScrollView
				contentContainerClassName="grow px-6 pt-16 pb-10"
				keyboardShouldPersistTaps="handled"
				showsVerticalScrollIndicator={false}
			>
				{/* Header */}
				<View className="mb-10 items-center">
					<Text className="text-foreground mb-3 text-center text-3xl font-bold">
						<Trans>Reset your password</Trans>
					</Text>
					<Text className="text-muted-foreground text-center text-base leading-6">
						<Trans>
							Enter your email address and we'll send you a link to reset your
							password.
						</Trans>
					</Text>
				</View>

				{/* Content */}
				<View className="flex-1">
					{requestedFor ? (
						<View className="gap-4" testID="forgot-password-sent">
							{/* The same words for every address: never confirms an account. */}
							<Text className="text-foreground text-center text-base leading-6">
								{t`If an account exists for ${requestedFor}, we've sent a link to reset your password. Open it on this phone or any browser. It stays valid for 10 minutes.`}
							</Text>
							{error ? (
								<ErrorText className="text-center">
									{failureMessage(error)}
								</ErrorText>
							) : null}
							<Button
								onPress={() => void request(requestedFor)}
								variant="outline"
								disabled={!canSend}
								className="w-full"
							>
								{secondsLeft > 0
									? t`Send again in ${secondsLeft}s`
									: isSending
										? t`Sending...`
										: t`Send again`}
							</Button>
							<TouchableOpacity onPress={reset} accessibilityRole="button">
								<Text className="text-primary text-center text-base">
									<Trans>Use a different email</Trans>
								</Text>
							</TouchableOpacity>
						</View>
					) : (
						<View className="gap-4">
							<View className="gap-2">
								<Text className="text-foreground text-base">
									<Trans>Email</Trans>
								</Text>
								<Controller
									control={control}
									name="email"
									render={({ field: { onChange, onBlur, value } }) => (
										<Input
											placeholder="m@example.com"
											value={value}
											onChangeText={onChange}
											onBlur={onBlur}
											autoCapitalize="none"
											autoCorrect={false}
											autoComplete="email"
											keyboardType="email-address"
											returnKeyType="done"
											onSubmitEditing={handleSubmit(onSubmit)}
											error={!!errors.email}
											autoFocus
										/>
									)}
								/>
								{errors.email && <ErrorText>{errors.email.message}</ErrorText>}
							</View>

							{error ? <ErrorText>{failureMessage(error)}</ErrorText> : null}

							<Button
								onPress={() => handleSubmit(onSubmit)()}
								disabled={!isValid || !canSend}
								className="mt-2"
							>
								{isSending
									? t`Sending...`
									: secondsLeft > 0
										? t`Send again in ${secondsLeft}s`
										: t`Send reset link`}
							</Button>
						</View>
					)}
				</View>

				{/* Footer */}
				<View className="mt-auto flex-row items-center justify-center pt-8">
					<Text className="text-muted-foreground text-base">
						<Trans>Remember your password?</Trans>{' '}
					</Text>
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
