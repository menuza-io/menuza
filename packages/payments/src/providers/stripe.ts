/**
 * Stripe Payment Provider Implementation
 */

import Stripe from 'stripe'
import { toPublicStripeError } from '../sanitize-stripe-error.js'
import {
	type PaymentProvider,
	type Product,
	type Price,
	type PlansAndPrices,
	type CheckoutSession,
	type CheckoutSessionOptions,
	type Subscription,
	type SubscriptionUpdateOptions,
	type CustomerPortalSession,
	type CustomerPortalOptions,
	type BillingIssue,
	type Invoice,
	type PayInvoiceResult,
	type WebhookEvent,
} from '../types'

/**
 * Whether an invoice belongs to a subscription. The Basil API moved the
 * subscription onto `parent.subscription_details`; older versions had it on the
 * invoice itself.
 */
function invoiceBelongsToSubscription(
	invoice: Stripe.Invoice,
	subscriptionId: string,
): boolean {
	const parent = (
		invoice as unknown as {
			parent?: { subscription_details?: { subscription?: unknown } }
		}
	).parent?.subscription_details?.subscription
	const direct = (invoice as unknown as { subscription?: unknown }).subscription
	const id = parent ?? direct
	return typeof id === 'string'
		? id === subscriptionId
		: typeof id === 'object' && id !== null
			? (id as { id?: string }).id === subscriptionId
			: false
}

export class StripeProvider implements PaymentProvider {
	private stripe: Stripe

	constructor(config: {
		apiKey: string
		apiVersion?: string
		/** Override the transport (the local payment mock). */
		httpClient?: Stripe.HttpClient
	}) {
		if (!config.apiKey) {
			throw new Error('Stripe API key is required')
		}

		if (!config.apiKey.startsWith('sk_')) {
			throw new Error(
				'Stripe API key does not appear to be valid (should start with sk_)',
			)
		}

		this.stripe = new Stripe(config.apiKey, {
			apiVersion:
				(config.apiVersion as Stripe.LatestApiVersion) || '2025-08-27.basil',
			httpClient: config.httpClient ?? Stripe.createFetchHttpClient(),
		})
	}

	/**
	 * Get the underlying Stripe instance (for advanced usage)
	 */
	getClient(): Stripe {
		return this.stripe
	}

	async getProducts(): Promise<Product[]> {
		try {
			const products = await this.stripe.products.list({
				active: true,
				limit: 10,
			})

			return products.data.map((product) => ({
				id: product.id,
				name: product.name,
				description: product.description,
				defaultPriceId: product.default_price as string | undefined,
				metadata: product.metadata ?? {},
			}))
		} catch (error: unknown) {
			const publicError = toPublicStripeError(
				error,
				'Failed to fetch Stripe products',
			)
			console.error('StripeProvider: Failed to fetch products:', publicError)
			throw publicError
		}
	}

	async getPrices(): Promise<Price[]> {
		try {
			const prices = await this.stripe.prices.list({
				active: true,
				limit: 200,
				type: 'recurring',
				expand: ['data.tiers'],
			})

			return prices.data.map((price) => ({
				id: price.id,
				productId:
					typeof price.product === 'string' ? price.product : price.product.id,
				unitAmount: price.unit_amount,
				interval: price.recurring?.interval,
				trialPeriodDays: price.recurring?.trial_period_days,
				currency: price.currency,
				tiers: price.tiers?.map((tier) => ({
					up_to: tier.up_to,
					unit_amount: tier.unit_amount,
					flat_amount: tier.flat_amount,
				})),
			}))
		} catch (error: unknown) {
			const publicError = toPublicStripeError(
				error,
				'Failed to fetch Stripe prices',
			)
			console.error('StripeProvider: Failed to fetch prices:', publicError)
			throw publicError
		}
	}

	async getPlansAndPrices(): Promise<PlansAndPrices> {
		const products = await this.getProducts()
		const prices = await this.getPrices()

		const basePlan = products.find((product) => product.name === 'Base')
		const plusPlan = products.find((product) => product.name === 'Plus')

		// Filter for monthly and yearly prices
		const monthlyPrices = prices.filter(
			(price) => price.interval === 'month' && price.currency === 'usd',
		)
		const yearlyPrices = prices.filter(
			(price) => price.interval === 'year' && price.currency === 'usd',
		)

		// Find prices for each plan and interval
		const basePriceMonthly = monthlyPrices.find(
			(price) => price.productId === basePlan?.id,
		)
		const basePriceYearly = yearlyPrices.find(
			(price) => price.productId === basePlan?.id,
		)
		const plusPriceMonthly = monthlyPrices.find(
			(price) => price.productId === plusPlan?.id,
		)
		const plusPriceYearly = yearlyPrices.find(
			(price) => price.productId === plusPlan?.id,
		)

		return {
			plans: { base: basePlan, plus: plusPlan },
			prices: {
				base: {
					monthly: basePriceMonthly,
					yearly: basePriceYearly,
				},
				plus: {
					monthly: plusPriceMonthly,
					yearly: plusPriceYearly,
				},
			},
		}
	}

	async createCheckoutSession(
		options: CheckoutSessionOptions,
	): Promise<CheckoutSession> {
		const sessionData: Stripe.Checkout.SessionCreateParams = {
			payment_method_types: ['card'],
			line_items: [
				{
					price: options.priceId,
					quantity: options.quantity,
				},
			],
			mode: 'subscription',
			success_url: options.successUrl,
			cancel_url: options.cancelUrl,
			customer: options.customerId,
			client_reference_id: options.clientReferenceId,
			allow_promotion_codes: options.allowPromotionCodes,
			payment_method_collection: options.paymentMethodCollection,
			metadata: options.metadata,
		}

		if (options.trialPeriodDays !== undefined) {
			sessionData.subscription_data = {
				trial_period_days: options.trialPeriodDays,
			}
		}

		const requestOptions = options.idempotencyKey
			? { idempotencyKey: options.idempotencyKey }
			: undefined

		const session = await this.stripe.checkout.sessions.create(
			sessionData,
			requestOptions,
		)

		return {
			id: session.id,
			url: session.url || '',
			customerId: session.customer as string | undefined,
			subscriptionId: session.subscription as string | undefined,
		}
	}

	async retrieveCheckoutSession(sessionId: string): Promise<CheckoutSession> {
		const session = await this.stripe.checkout.sessions.retrieve(sessionId)

		return {
			id: session.id,
			url: session.url || '',
			customerId: session.customer as string | undefined,
			subscriptionId: session.subscription as string | undefined,
		}
	}

	async retrieveSubscription(subscriptionId: string): Promise<Subscription> {
		const sub = await this.stripe.subscriptions.retrieve(subscriptionId)

		return {
			id: sub.id,
			status: sub.status as any,
			customerId: sub.customer as string,
			productId: (sub.items.data[0]?.plan.product as string) || '',
			priceId: sub.items.data[0]?.price.id || '',
			trialEnd: sub.trial_end ? new Date(sub.trial_end * 1000) : null,
			currentPeriodEnd: (sub as any).current_period_end
				? new Date((sub as any).current_period_end * 1000)
				: undefined,
			cancelAtPeriodEnd: (sub as any).cancel_at_period_end,
			quantity: sub.items.data[0]?.quantity,
			items: sub.items.data.map((item) => ({
				id: item.id,
				priceId: item.price.id,
				quantity: item.quantity,
			})),
			created: sub.created,
		}
	}

	async listSubscriptions(customerId: string): Promise<Subscription[]> {
		const subscriptions = await this.stripe.subscriptions.list({
			customer: customerId,
			status: 'all',
		})

		return subscriptions.data.map((sub) => ({
			id: sub.id,
			status: sub.status as any,
			customerId: sub.customer as string,
			productId: (sub.items.data[0]?.plan.product as string) || '',
			priceId: sub.items.data[0]?.price.id || '',
			trialEnd: sub.trial_end ? new Date(sub.trial_end * 1000) : null,
			currentPeriodEnd: (sub as any).current_period_end
				? new Date((sub as any).current_period_end * 1000)
				: undefined,
			cancelAtPeriodEnd: (sub as any).cancel_at_period_end,
			quantity: sub.items.data[0]?.quantity,
			items: sub.items.data.map((item) => ({
				id: item.id,
				priceId: item.price.id,
				quantity: item.quantity,
			})),
			created: sub.created,
		}))
	}

	async updateSubscription(
		options: SubscriptionUpdateOptions,
	): Promise<Subscription> {
		const subscription = await this.stripe.subscriptions.retrieve(
			options.subscriptionId,
		)

		const updateParams: Stripe.SubscriptionUpdateParams = {
			items: [
				{
					id: subscription.items.data[0]?.id,
					price: options.priceId,
					quantity: options.quantity,
				},
			],
			proration_behavior: options.prorationBehavior || 'create_prorations',
		}

		// Preserve trial period if requested and subscription is currently trialing
		if (
			options.preserveTrialEnd &&
			subscription.status === 'trialing' &&
			subscription.trial_end
		) {
			updateParams.trial_end = subscription.trial_end
		}

		const updatedSub = await this.stripe.subscriptions.update(
			options.subscriptionId,
			updateParams,
		)

		return {
			id: updatedSub.id,
			status: updatedSub.status as any,
			customerId: updatedSub.customer as string,
			productId: (updatedSub.items.data[0]?.plan.product as string) || '',
			priceId: updatedSub.items.data[0]?.price.id || '',
			trialEnd: updatedSub.trial_end
				? new Date(updatedSub.trial_end * 1000)
				: null,
			currentPeriodEnd: (updatedSub as any).current_period_end
				? new Date((updatedSub as any).current_period_end * 1000)
				: undefined,
			cancelAtPeriodEnd: (updatedSub as any).cancel_at_period_end,
			quantity: updatedSub.items.data[0]?.quantity,
			items: updatedSub.items.data.map((item) => ({
				id: item.id,
				priceId: item.price.id,
				quantity: item.quantity,
			})),
			created: updatedSub.created,
		}
	}

	async cancelSubscription(subscriptionId: string): Promise<Subscription> {
		const sub = await this.stripe.subscriptions.cancel(subscriptionId)

		return {
			id: sub.id,
			status: sub.status as any,
			customerId: sub.customer as string,
			productId: (sub.items.data[0]?.plan.product as string) || '',
			priceId: sub.items.data[0]?.price.id || '',
			trialEnd: sub.trial_end ? new Date(sub.trial_end * 1000) : null,
			currentPeriodEnd: (sub as any).current_period_end
				? new Date((sub as any).current_period_end * 1000)
				: undefined,
			cancelAtPeriodEnd: (sub as any).cancel_at_period_end,
			quantity: sub.items.data[0]?.quantity,
			items: sub.items.data.map((item) => ({
				id: item.id,
				priceId: item.price.id,
				quantity: item.quantity,
			})),
			created: sub.created,
		}
	}

	async createCustomerPortalSession(
		options: CustomerPortalOptions,
	): Promise<CustomerPortalSession> {
		let configuration: Stripe.BillingPortal.Configuration | undefined

		const configurations = await this.stripe.billingPortal.configurations.list()

		if (configurations.data.length > 0) {
			configuration = configurations.data[0]
		} else if (options.productId) {
			// Create a new configuration if none exists
			const product = await this.stripe.products.retrieve(options.productId)
			if (!product.active) {
				throw new Error('Product is not active in Stripe')
			}

			const prices = await this.stripe.prices.list({
				product: product.id,
				active: true,
			})
			if (prices.data.length === 0) {
				throw new Error('No active prices found for the product')
			}

			configuration = await this.stripe.billingPortal.configurations.create({
				business_profile: {
					headline: 'Manage your subscription',
				},
				features: {
					payment_method_update: {
						enabled: true,
					},
					subscription_update: {
						enabled: true,
						default_allowed_updates: ['price', 'quantity', 'promotion_code'],
						proration_behavior: 'create_prorations',
						products: [
							{
								product: product.id,
								prices: prices.data.map((price) => price.id),
							},
						],
					},
					subscription_cancel: {
						enabled: true,
						mode: 'at_period_end',
						cancellation_reason: {
							enabled: true,
							options: [
								'too_expensive',
								'missing_features',
								'switched_service',
								'unused',
								'other',
							],
						},
					},
				},
			})
		}

		const session = await this.stripe.billingPortal.sessions.create({
			customer: options.customerId,
			return_url: options.returnUrl,
			configuration: configuration?.id,
		})

		return {
			id: session.id,
			url: session.url,
		}
	}

	async listInvoices(customerId: string, limit = 20): Promise<Invoice[]> {
		try {
			const invoices = await this.stripe.invoices.list({
				customer: customerId,
				limit,
			})

			return invoices.data.map((invoice) => ({
				id: invoice.id || '',
				number: invoice.number,
				status: invoice.status,
				amountPaid: invoice.amount_paid,
				amountDue: invoice.amount_due,
				currency: invoice.currency,
				created: invoice.created,
				dueDate: invoice.due_date,
				hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
				invoicePdf: invoice.invoice_pdf ?? null,
				periodStart: invoice.period_start,
				periodEnd: invoice.period_end,
			}))
		} catch (error: unknown) {
			const publicError = toPublicStripeError(
				error,
				'Failed to fetch Stripe invoices',
			)
			console.error('StripeProvider: Error fetching invoices:', publicError)
			return []
		}
	}

	async getBillingIssue(
		customerId: string,
		subscriptionId: string,
	): Promise<BillingIssue> {
		try {
			const open = await this.stripe.invoices.list({
				customer: customerId,
				subscription: subscriptionId,
				status: 'open',
				limit: 10,
			})
			// Only the invoice of THIS subscription: never another subscription's,
			// an add-on's or a one-off invoice, which Retry payment must not charge.
			const invoice =
				open.data.find((candidate) =>
					invoiceBelongsToSubscription(candidate, subscriptionId),
				) ?? null
			if (!invoice) return { invoice: null, attempts: [] }

			const failedCharges: Stripe.Charge[] = []
			const invoiceId = invoice.id ?? ''

			// Prefer Basil InvoicePayment -> PaymentIntent charge lookup when
			// available so charges are strictly bound to this invoice.
			const invoicePaymentsApi = (
				this.stripe as unknown as {
					invoicePayments?: {
						list: (params: {
							invoice: string
							limit?: number
							starting_after?: string
						}) => Promise<{
							data: Array<{
								id: string
								payment?: { payment_intent?: string | { id?: string } | null }
							}>
							has_more?: boolean
						}>
					}
				}
			).invoicePayments

			let usedInvoicePayments = false
			if (invoiceId && invoicePaymentsApi?.list) {
				const paymentIntentIds = new Set<string>()
				let piAfter: string | undefined
				for (let page = 0; page < 10; page++) {
					const payments = await invoicePaymentsApi.list({
						invoice: invoiceId,
						limit: 100,
						...(piAfter ? { starting_after: piAfter } : {}),
					})
					usedInvoicePayments = true
					for (const item of payments.data) {
						const pi = item.payment?.payment_intent
						const piId = typeof pi === 'string' ? pi : pi?.id
						if (piId) paymentIntentIds.add(piId)
					}
					if (!payments.has_more || payments.data.length === 0) break
					piAfter = payments.data.at(-1)?.id
				}
				for (const piId of paymentIntentIds) {
					let chargeAfter: string | undefined
					for (let page = 0; page < 10; page++) {
						const pageResult = await this.stripe.charges.list({
							payment_intent: piId,
							limit: 100,
							...(chargeAfter ? { starting_after: chargeAfter } : {}),
						})
						for (const charge of pageResult.data) {
							if (charge.status === 'failed') failedCharges.push(charge)
						}
						if (!pageResult.has_more || pageResult.data.length === 0) break
						chargeAfter = pageResult.data.at(-1)?.id
					}
				}
			}

			if (!usedInvoicePayments) {
				let chargeAfter: string | undefined
				for (let page = 0; page < 10; page++) {
					const pageResult = await this.stripe.charges.list({
						customer: customerId,
						limit: 100,
						...(chargeAfter ? { starting_after: chargeAfter } : {}),
					})
					let reachedBeforeInvoice = false
					for (const charge of pageResult.data) {
						if (charge.created < invoice.created - 1) {
							reachedBeforeInvoice = true
							continue
						}
						if (charge.status !== 'failed') continue
						const chargeInvoice = (charge as unknown as { invoice?: unknown })
							.invoice
						if (chargeInvoice !== undefined && chargeInvoice !== null) {
							const id =
								typeof chargeInvoice === 'string'
									? chargeInvoice
									: (chargeInvoice as { id?: string }).id
							if (id === invoiceId) failedCharges.push(charge)
						} else {
							failedCharges.push(charge)
						}
					}
					if (
						reachedBeforeInvoice ||
						!pageResult.has_more ||
						pageResult.data.length === 0
					) {
						break
					}
					chargeAfter = pageResult.data.at(-1)?.id
				}
			}

			const attempts = failedCharges
				.sort((a, b) => b.created - a.created)
				.map((charge) => ({
					at: charge.created,
					brand: charge.payment_method_details?.card?.brand ?? null,
					last4: charge.payment_method_details?.card?.last4 ?? null,
					reason: charge.failure_code ?? null,
				}))
			return {
				invoice: {
					id: invoiceId,
					amountDue: invoice.amount_due,
					currency: invoice.currency,
					attemptCount: invoice.attempt_count,
					nextPaymentAttempt: invoice.next_payment_attempt ?? null,
					hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
					created: invoice.created,
				},
				attempts,
			}
		} catch (error: unknown) {
			const publicError = toPublicStripeError(
				error,
				'Failed to fetch the Stripe billing issue',
			)
			console.error(
				'StripeProvider: Error fetching billing issue:',
				publicError,
			)
			throw publicError
		}
	}

	async payInvoice(
		invoiceId: string,
		options: { idempotencyKey: string; subscriptionId: string },
	): Promise<PayInvoiceResult> {
		try {
			// Second guard: pay only an invoice of the named subscription.
			const current = await this.stripe.invoices.retrieve(invoiceId)
			if (!invoiceBelongsToSubscription(current, options.subscriptionId)) {
				return { status: 'failed', reason: 'invoice_not_payable' }
			}
			// Preserve idempotent success when an earlier attempt or automatic
			// collection already paid this invoice.
			if (current.status === 'paid') {
				return { status: 'paid' }
			}
			if (current.status !== 'open') {
				return { status: 'failed', reason: 'invoice_not_payable' }
			}
			const invoice = await this.stripe.invoices.pay(
				invoiceId,
				{},
				{ idempotencyKey: options.idempotencyKey },
			)
			return invoice.status === 'paid'
				? { status: 'paid' }
				: { status: 'failed', reason: null }
		} catch (error: unknown) {
			const errorType = (error as { type?: string })?.type
			if (errorType === 'StripeCardError') {
				return {
					status: 'failed',
					reason: (error as { code?: string }).code ?? null,
				}
			}
			if (errorType === 'StripeInvalidRequestError') {
				try {
					const rechecked = await this.stripe.invoices.retrieve(invoiceId)
					if (
						invoiceBelongsToSubscription(rechecked, options.subscriptionId) &&
						rechecked.status === 'paid'
					) {
						return { status: 'paid' }
					}
				} catch {
					// Fall through to public error handling below.
				}
			}
			const publicError = toPublicStripeError(
				error,
				'Failed to pay the Stripe invoice',
			)
			console.error('StripeProvider: Error paying invoice:', publicError)
			throw publicError
		}
	}

	async constructWebhookEvent(
		payload: string | Buffer,
		signature: string,
		secret: string,
	): Promise<WebhookEvent> {
		const event = this.stripe.webhooks.constructEvent(
			payload,
			signature,
			secret,
		)

		return {
			id: event.id,
			type: event.type,
			data: event.data.object,
		}
	}

	// Test helpers
	async createTestClock(): Promise<{ id: string; frozenTime: number }> {
		const testClock = await this.stripe.testHelpers.testClocks.create({
			frozen_time: Math.floor(new Date().getTime() / 1000),
		})

		return {
			id: testClock.id,
			frozenTime: testClock.frozen_time,
		}
	}

	async createTestCustomer(testClockId?: string): Promise<{ id: string }> {
		const customer = await this.stripe.customers.create({
			test_clock: testClockId,
		})

		return {
			id: customer.id,
		}
	}
}
