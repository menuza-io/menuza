/**
 * A stateful in-memory stand-in for the Stripe provider, for tests of plan
 * changes and billed quantities (#127, #128). The local payment emulator
 * (`docs/payments-mock.md`) covers Connect, Checkout and refunds but not
 * subscriptions or products, so these tests drive the same `PaymentProvider`
 * interface through this fake, with no network and no real key. It records
 * every write so a test can prove a replay changed nothing.
 */
export type FakeSubscription = {
	id: string
	status: string
	customerId: string
	productId: string
	priceId: string
	quantity: number
	created: number
}

export type FakeProduct = {
	id: string
	name: string
	description: string | null
	metadata?: Record<string, string>
}

export type FakeStripeState = {
	products: FakeProduct[]
	subscriptions: Map<string, FakeSubscription>
	/** Every `updateSubscription` call, in order. */
	updates: Array<{
		subscriptionId: string
		quantity?: number
		prorationBehavior?: string
	}>
	cancelled: string[]
	/** Every checkout session created, with the quantity it asked for. */
	checkouts: Array<{ priceId: string; quantity: number }>
	failRetrieve: Set<string>
	failUpdate: Set<string>
}

export function createFakeStripeState(): FakeStripeState {
	return {
		products: [],
		subscriptions: new Map(),
		updates: [],
		cancelled: [],
		checkouts: [],
		failRetrieve: new Set(),
		failUpdate: new Set(),
	}
}

export function createFakeStripeProvider(state: FakeStripeState) {
	const view = (sub: FakeSubscription) => ({
		id: sub.id,
		status: sub.status,
		customerId: sub.customerId,
		productId: sub.productId,
		priceId: sub.priceId,
		trialEnd: null,
		quantity: sub.quantity,
		created: sub.created,
		items: [
			{ id: `si_${sub.id}`, priceId: sub.priceId, quantity: sub.quantity },
		],
	})
	const retrieve = async (id: string) => {
		const sub = state.subscriptions.get(id)
		if (!sub || state.failRetrieve.has(id)) {
			throw new Error(`No such subscription: ${id}`)
		}
		return view(sub)
	}
	return {
		// Only what duplicate-subscription cleanup reads from the raw client.
		getClient: () => ({
			subscriptions: {
				list: async ({ customer }: { customer: string }) => ({
					data: [...state.subscriptions.values()]
						.filter((sub) => sub.customerId === customer)
						.map((sub) => ({
							id: sub.id,
							status: sub.status,
							created: sub.created,
						})),
				}),
				cancel: async (id: string) => {
					const sub = state.subscriptions.get(id)
					if (sub) sub.status = 'canceled'
					state.cancelled.push(id)
					return {}
				},
			},
		}),
		getProducts: async () => state.products,
		getPrices: async () => [],
		getPlansAndPrices: async () => ({
			plans: {
				base: state.products.find((p) => p.name === 'Base'),
				plus: state.products.find((p) => p.name === 'Plus'),
			},
			prices: {
				base: {
					monthly: { id: 'price_base_month', productId: 'prod_base' },
					yearly: { id: 'price_base_year', productId: 'prod_base' },
				},
				plus: {
					monthly: { id: 'price_plus_month', productId: 'prod_plus' },
					yearly: { id: 'price_plus_year', productId: 'prod_plus' },
				},
			},
		}),
		createCheckoutSession: async (options: {
			priceId: string
			quantity: number
		}) => {
			state.checkouts.push({
				priceId: options.priceId,
				quantity: options.quantity,
			})
			return { id: 'cs_fake', url: 'https://pay.example/checkout' }
		},
		retrieveSubscription: retrieve,
		listSubscriptions: async (customerId: string) =>
			[...state.subscriptions.values()]
				.filter((sub) => sub.customerId === customerId)
				.map(view),
		cancelSubscription: async (id: string) => {
			const sub = state.subscriptions.get(id)
			if (sub) sub.status = 'canceled'
			state.cancelled.push(id)
			return retrieve(id)
		},
		updateSubscription: async (options: {
			subscriptionId: string
			quantity?: number
			prorationBehavior?: string
		}) => {
			if (state.failUpdate.has(options.subscriptionId)) {
				throw new Error('Stripe update failed')
			}
			const sub = state.subscriptions.get(options.subscriptionId)
			if (!sub)
				throw new Error(`No such subscription: ${options.subscriptionId}`)
			state.updates.push({
				subscriptionId: options.subscriptionId,
				quantity: options.quantity,
				prorationBehavior: options.prorationBehavior,
			})
			if (options.quantity !== undefined) sub.quantity = options.quantity
			return retrieve(options.subscriptionId)
		},
	}
}
