'use client'

import { useChat, type UIMessage } from '@ai-sdk/react'
import { t } from '@lingui/core/macro'
import { useLingui } from '@lingui/react'
import { Trans } from '@lingui/react/macro'
import { cn } from '@repo/ui'
import {
	DefaultChatTransport,
	lastAssistantMessageIsCompleteWithToolCalls,
} from 'ai'
import React, {
	useState,
	useEffect,
	useId,
	useMemo,
	useRef,
	useCallback,
} from 'react'
import { Badge } from '@repo/ui/badge'
import { Button } from '@repo/ui/button'
import { Icon } from '@repo/ui/icon'
import {
	Conversation,
	ConversationContent,
	ConversationScrollButton,
} from './ai-elements/conversation.js'
import { Loader } from './ai-elements/loader.js'
import { Message, MessageContent } from './ai-elements/message.js'
import {
	ACCEPTED_IMAGE_TYPES,
	keepRecentImages,
	MAX_ATTACHMENTS,
	type ChatAttachment,
} from './chat-attachments.js'
import { ChatAttachmentList } from './chat-attachment-list.js'
import { useChatAttachments } from './use-chat-attachments.js'
import { AnswerFeedback, type AnswerFeedbackValue } from './answer-feedback.js'
import {
	speechLanguageFor,
	type SpeechLanguage,
	type SpeechPolicy,
} from './speech-input.js'
import { useSpeechInput } from './use-speech-input.js'
import { type AnswerContext, answerContext } from './answer-feedback-context.js'
import { Response } from './ai-elements/response.js'
import { Suggestions, Suggestion } from './ai-elements/suggestion.js'
import { brand } from '@repo/config/brand'

/** Voice input (#320). Omitted, the chat has no microphone. */
export interface AIChatVoice {
	/**
	 * Where speech may be processed for this organization: `cloud` when a cloud
	 * speech service is allowed for its region, `on-device` otherwise.
	 */
	policy: SpeechPolicy
	/**
	 * Turns a recording into text through the App, for browsers without a
	 * recogniser. Omit it where no speech service is allowed.
	 */
	transcribe?: (audio: Blob, language: SpeechLanguage) => Promise<string>
}

/** Rating of assistant answers (#321). Omitted, the chat shows no thumbs. */
export interface AIChatFeedback {
	/** Saves a rating; rejects when it could not be saved. */
	save: (input: {
		/** One id per chat, so the rated answers of a conversation read together. */
		conversationId: string
		messageId: string
		value: AnswerFeedbackValue
		context: AnswerContext
	}) => Promise<void>
	/** Withdraws a saved rating; rejects when it could not be removed. */
	withdraw: (messageId: string) => Promise<void>
}

export interface AIChatProps {
	/**
	 * Optional. When provided, the chat is scoped to that note: the route
	 * handler fetches note context, permissions are enforced, and the
	 * empty-state suggestions target that note. When omitted, the chat
	 * runs as a general (note-less) conversation.
	 */
	noteId?: string
	pageId?: string
	orgSlug?: string
	currentPath?: string
	routeParams?: Record<string, string>
	userName?: string
	greeting?: string
	subtitle?: string
	placeholder?: string
	initialSuggestions?: string[]
	className?: string
	onToolCall?: (options: { toolCall: any }) => any
	/**
	 * Maps tool inputs to human-readable destination labels for navigation cards.
	 */
	resolveDestinationLabel?: (
		toolName: string,
		input: Record<string, unknown>,
	) => string | undefined
	/**
	 * When set, chat messages are restored from and saved to sessionStorage
	 * so the conversation survives route changes and remounts.
	 */
	persistKey?: string
	/**
	 * A message to send as soon as the chat can take it, for callers that
	 * collect the question elsewhere (the home prompt). The chat sends it once
	 * and then calls `onPendingMessageSent`, so the caller can clear it.
	 */
	pendingMessage?: { text: string; files?: ChatAttachment[] } | null
	onPendingMessageSent?: () => void
	feedback?: AIChatFeedback
	voice?: AIChatVoice
}

function loadPersistedMessages(storageKey: string): UIMessage[] | undefined {
	if (typeof window === 'undefined') return undefined
	try {
		const raw = window.sessionStorage.getItem(storageKey)
		if (!raw) return undefined
		const parsed = JSON.parse(raw)
		return Array.isArray(parsed) ? (parsed as UIMessage[]) : undefined
	} catch {
		return undefined
	}
}

function buildPersistStorageKey(persistKey: string) {
	return `ai-chat:${persistKey}`
}

type StoredRatings = Record<string, AnswerFeedbackValue>

function loadRatings(persistKey: string | undefined): StoredRatings {
	if (!persistKey || typeof window === 'undefined') return {}
	try {
		const raw = window.sessionStorage.getItem(`ai-chat-ratings:${persistKey}`)
		const parsed: unknown = raw ? JSON.parse(raw) : {}
		return parsed && typeof parsed === 'object' ? (parsed as StoredRatings) : {}
	} catch {
		return {}
	}
}

/** One id per chat, kept for the session so every rated answer of it reads together. */
function loadConversationId(persistKey: string | undefined): string {
	const fresh = () =>
		typeof crypto !== 'undefined' && 'randomUUID' in crypto
			? crypto.randomUUID()
			: `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
	if (!persistKey || typeof window === 'undefined') return fresh()
	try {
		const key = `ai-chat-conversation:${persistKey}`
		const existing = window.sessionStorage.getItem(key)
		if (existing) return existing
		const id = fresh()
		window.sessionStorage.setItem(key, id)
		return id
	} catch {
		return fresh()
	}
}

function buildChatApiUrl({
	noteId,
	orgSlug,
}: {
	noteId?: string
	orgSlug?: string
}) {
	const params = new URLSearchParams()
	if (noteId) params.set('noteId', noteId)
	if (orgSlug) params.set('orgSlug', orgSlug)
	const query = params.toString()
	return query ? `/api/ai/chat?${query}` : '/api/ai/chat'
}

function hasReplyContent(message: UIMessage | undefined) {
	if (!message || message.role !== 'assistant') return false
	return message.parts.some(
		(part) =>
			(part.type === 'text' && part.text.trim().length > 0) ||
			part.type === 'dynamic-tool' ||
			part.type.startsWith('tool-'),
	)
}

/** An answer with words in it: a reply that only ran a tool has nothing to rate. */
function hasReplyText(message: UIMessage) {
	return message.parts.some(
		(part) => part.type === 'text' && part.text.trim().length > 0,
	)
}

function resolveToolName(part: { toolName?: string; type?: string }) {
	return (
		part.toolName ||
		(typeof part.type === 'string' && part.type.startsWith('tool-')
			? part.type.replace(/^tool-/, '')
			: part.type) ||
		'action'
	)
}

function humanizeDestinationId(value: string) {
	return value
		.split(/[-_]/u)
		.filter(Boolean)
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
		.join(' ')
}

function resolveNavigationTitle(
	toolName: string,
	input: Record<string, unknown>,
	resolveDestinationLabel?: AIChatProps['resolveDestinationLabel'],
) {
	const resolved = resolveDestinationLabel?.(toolName, input)
	if (resolved) return resolved

	if (typeof input.title === 'string' && input.title.trim()) {
		return input.title.trim()
	}

	if (toolName === 'navigateToPage') {
		return 'the page editor'
	}

	const routeId =
		typeof input.routeId === 'string'
			? input.routeId
			: typeof input.pageId === 'string'
				? input.pageId
				: ''
	if (routeId) return humanizeDestinationId(routeId)

	return 'this page'
}

function useToolActivityLabel(toolName: string, isComplete: boolean) {
	const { _ } = useLingui()

	const labels: Record<string, { active: string; done: string }> = {
		getPageDetails: {
			active: _(t`Reading page details`),
			done: _(t`Read page details`),
		},
		createPage: {
			active: _(t`Creating page`),
			done: _(t`Created page`),
		},
		addSection: {
			active: _(t`Adding section`),
			done: _(t`Added section`),
		},
		updateSection: {
			active: _(t`Updating section`),
			done: _(t`Updated section`),
		},
		removeSection: {
			active: _(t`Removing section`),
			done: _(t`Removed section`),
		},
	}

	const label = labels[toolName]
	if (label) return isComplete ? label.done : label.active
	return isComplete ? _(t`Done`) : _(t`Working on it`)
}

function ActivityStatusRow({
	label,
	state,
	errorText,
	showDoneBadge = true,
}: {
	label: string
	state: string
	errorText?: string
	showDoneBadge?: boolean
}) {
	const isPending = state === 'input-available' || state === 'input-streaming'
	const isCompleted = state === 'output-available'
	const isError = state === 'output-error' || Boolean(errorText)

	return (
		<div
			className={cn(
				'border-border/60 bg-muted/30 my-2 flex items-center gap-2.5 rounded-lg border px-3 py-2',
				isError && 'border-destructive/30 bg-destructive/5',
			)}
		>
			{isPending ? (
				<Loader size={14} className="text-muted-foreground shrink-0" />
			) : isError ? (
				<Icon
					name="octagon-alert"
					className="text-destructive size-3.5 shrink-0"
				/>
			) : (
				<Icon name="check-circle" className="text-primary size-3.5 shrink-0" />
			)}
			<p
				className={cn(
					'min-w-0 flex-1 text-sm',
					isError ? 'text-destructive' : 'text-muted-foreground',
				)}
			>
				{isError
					? errorText || <Trans>Something went wrong. Try again.</Trans>
					: label}
			</p>
			{showDoneBadge && isCompleted && !isError ? (
				<Badge variant="secondary" className="shrink-0 text-[10px]">
					<Trans>Done</Trans>
				</Badge>
			) : null}
		</div>
	)
}

function NavigationConfirmCard({
	routeTitle,
	state,
	output,
	onConfirm,
	onCancel,
}: {
	routeTitle: string
	state: string
	output?: unknown
	onConfirm: () => void
	onCancel: () => void
}) {
	const { _ } = useLingui()
	const isCompleted = state === 'output-available'
	const isError = state === 'output-error'
	const outputText = typeof output === 'string' ? output : ''
	const wasDeclined =
		outputText.toLowerCase().includes('declined') ||
		outputText.toLowerCase().includes('cancelled')

	if (isCompleted && !isError) {
		return (
			<ActivityStatusRow
				label={
					wasDeclined
						? _(t`Stayed on current page`)
						: _(t`Opened ${routeTitle}`)
				}
				state={state}
				showDoneBadge={false}
			/>
		)
	}

	if (isError) {
		return (
			<ActivityStatusRow
				label={_(t`Couldn't open ${routeTitle}`)}
				state={state}
				errorText={_(t`Ask me to try again or choose a different destination.`)}
				showDoneBadge={false}
			/>
		)
	}

	return (
		<div className="border-border/60 bg-muted/20 my-2 space-y-3 rounded-lg border p-3">
			<div className="flex items-center gap-2.5">
				<Icon name="arrow-right" className="text-primary size-4 shrink-0" />
				<p className="text-foreground text-sm font-medium">
					<Trans>Open {routeTitle}?</Trans>
				</p>
			</div>
			<div className="flex gap-2">
				<Button
					type="button"
					size="sm"
					onClick={onConfirm}
					className="h-10 flex-1 text-xs font-medium"
				>
					<Trans>Go there</Trans>
				</Button>
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={onCancel}
					className="h-10 flex-1 text-xs font-medium"
				>
					<Trans>Not now</Trans>
				</Button>
			</div>
		</div>
	)
}

function ToolPartRenderer({
	part,
	onConfirmTool,
	onCancelTool,
	resolveDestinationLabel,
}: {
	part: any
	onConfirmTool?: (toolCallId: string, toolName: string, input: any) => void
	onCancelTool?: (toolCallId: string, toolName: string, input: any) => void
	resolveDestinationLabel?: AIChatProps['resolveDestinationLabel']
}) {
	const toolName = resolveToolName(part)
	const state =
		part.state || (part.output ? 'output-available' : 'input-available')
	const input = part.input || part.args || {}
	const isComplete = state === 'output-available'
	const activityLabel = useToolActivityLabel(toolName, isComplete)

	if (toolName === 'navigateToAppPage' || toolName === 'navigateToPage') {
		const title = resolveNavigationTitle(
			toolName,
			input,
			resolveDestinationLabel,
		)

		return (
			<NavigationConfirmCard
				routeTitle={title}
				state={state}
				output={part.output}
				onConfirm={() => onConfirmTool?.(part.toolCallId, toolName, input)}
				onCancel={() => onCancelTool?.(part.toolCallId, toolName, input)}
			/>
		)
	}

	return (
		<ActivityStatusRow
			label={activityLabel}
			state={state}
			errorText={part.errorText}
		/>
	)
}

// Message Content Component
function MessageContentRenderer({
	parts,
	isUser,
	onConfirmTool,
	onCancelTool,
	resolveDestinationLabel,
}: {
	parts: UIMessage['parts']
	isUser: boolean
	onConfirmTool?: (toolCallId: string, toolName: string, input: any) => void
	onCancelTool?: (toolCallId: string, toolName: string, input: any) => void
	resolveDestinationLabel?: AIChatProps['resolveDestinationLabel']
}) {
	if (isUser) {
		return (
			<div className="flex flex-col gap-2 leading-relaxed break-words whitespace-pre-wrap">
				{parts.some((part) => part.type === 'file') ? (
					<div className="flex flex-wrap gap-2">
						{parts.map((part, index) =>
							part.type === 'file' && part.mediaType.startsWith('image/') ? (
								<img
									key={index}
									src={part.url}
									alt={part.filename ?? ''}
									className="max-h-48 max-w-full rounded-lg object-cover"
								/>
							) : null,
						)}
					</div>
				) : null}
				{parts.map((part, index) => {
					if (part.type === 'text') {
						return <span key={index}>{part.text}</span>
					}
					return null
				})}
			</div>
		)
	}

	// Use the Response component for AI messages with markdown support & tool parts
	return (
		<div className="space-y-2 leading-relaxed">
			{parts.map((part, index) => {
				if (part.type === 'text') {
					return <Response key={index}>{part.text}</Response>
				}

				// Render tool calls / invocations
				if (
					part.type === 'dynamic-tool' ||
					(typeof part.type === 'string' && part.type.startsWith('tool-'))
				) {
					return (
						<ToolPartRenderer
							key={index}
							part={part}
							onConfirmTool={onConfirmTool}
							onCancelTool={onCancelTool}
							resolveDestinationLabel={resolveDestinationLabel}
						/>
					)
				}

				return null
			})}
		</div>
	)
}

// Smart suggestions hook based on context and conversation state
function useSmartSuggestions(messages: UIMessage[], hasContent: boolean) {
	const { _ } = useLingui()

	return useMemo(() => {
		if (messages.length === 0) {
			// Initial suggestions when no conversation has started
			return hasContent
				? [
						_(t`Summarize this note`),
						_(t`What are the key points?`),
						_(t`Suggest improvements`),
						_(t`Create action items`),
						_(t`Find potential issues`),
					]
				: [
						_(t`What can you help me with?`),
						_(t`Take me to settings`),
						_(t`Help me get started`),
						_(t`Draft something for me`),
					]
		}

		const conversationContext = messages
			.slice(-3)
			.map((m) => {
				const textParts = m.parts.filter((p) => p.type === 'text')
				return textParts.map((p) => (p.type === 'text' ? p.text : '')).join(' ')
			})
			.join(' ')
			.toLowerCase()

		// Context-aware follow-up suggestions
		if (
			conversationContext.includes('summary') ||
			conversationContext.includes('summarize')
		) {
			return [
				_(t`Make it more detailed`),
				_(t`Create bullet points`),
				_(t`What's missing?`),
				_(t`Add next steps`),
			]
		}

		if (
			conversationContext.includes('action') ||
			conversationContext.includes('todo')
		) {
			return [
				_(t`Prioritize these tasks`),
				_(t`Set deadlines`),
				_(t`Assign responsibilities`),
				_(t`Break down complex tasks`),
			]
		}

		if (
			conversationContext.includes('improve') ||
			conversationContext.includes('better')
		) {
			return [
				_(t`Show specific examples`),
				_(t`What tools can help?`),
				_(t`Create a plan`),
				_(t`Identify risks`),
			]
		}

		// General follow-up suggestions
		return [
			_(t`Tell me more`),
			_(t`Give me examples`),
			_(t`What else should I know?`),
			_(t`How can I implement this?`),
		]
	}, [messages, _])
}

function IconArrowUp({ className }: { className?: string }) {
	return (
		<svg
			className={className}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2.25"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="m5 12 7-7 7 7" />
			<path d="M12 19V5" />
		</svg>
	)
}

function IconSquare({ className }: { className?: string }) {
	return (
		<svg
			className={className}
			viewBox="0 0 24 24"
			fill="currentColor"
			aria-hidden="true"
		>
			<rect x="6" y="6" width="12" height="12" rx="2.5" />
		</svg>
	)
}

function IconRefresh({ className }: { className?: string }) {
	return (
		<svg
			className={className}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.75"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
			<path d="M21 3v5h-5" />
			<path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
			<path d="M3 21v-5h5" />
		</svg>
	)
}

export function AIChat({
	noteId,
	pageId,
	orgSlug,
	currentPath,
	routeParams,
	userName = brand.name,
	greeting,
	subtitle,
	placeholder,
	className,
	onToolCall,
	resolveDestinationLabel,
	persistKey,
	pendingMessage,
	onPendingMessageSent,
	feedback,
	voice,
}: AIChatProps) {
	const [input, setInput] = useState('')
	const [ratings, setRatings] = useState<StoredRatings>(() =>
		loadRatings(persistKey),
	)
	const conversationIdRef = useRef<string | null>(null)
	const {
		attachments,
		error: attachmentError,
		resizing,
		addFiles,
		remove: removeAttachment,
		clear: clearAttachments,
		onPaste: handlePaste,
	} = useChatAttachments()
	const fileInputRef = useRef<HTMLInputElement>(null)
	const textareaRef = useRef<HTMLTextAreaElement>(null)
	const pageIdRef = useRef(pageId)
	const currentPathRef = useRef(currentPath)
	const routeParamsRef = useRef(routeParams)
	const onToolCallRef = useRef(onToolCall)
	const addToolOutputRef = useRef<
		| null
		| ((args: { tool: string; toolCallId: string; output: unknown }) => void)
	>(null)
	const persistedMessages = useMemo(() => {
		if (!persistKey) return undefined
		return loadPersistedMessages(buildPersistStorageKey(persistKey))
	}, [persistKey])
	pageIdRef.current = pageId
	currentPathRef.current = currentPath
	routeParamsRef.current = routeParams
	onToolCallRef.current = onToolCall
	const { _, i18n } = useLingui()
	const errorMessageId = useId()
	// Id of the last message when the user pressed Stop, so a reply they cut
	// off is not reported as a failed one.
	const [stoppedAtMessageId, setStoppedAtMessageId] = useState<string>()
	// Return focus to the input once a retry settles (the button unmounts).
	const refocusInputRef = useRef(false)
	const transport = useMemo(
		() =>
			new DefaultChatTransport({
				api: buildChatApiUrl({ noteId, orgSlug }),
				// Same request the SDK builds by default, except that images from
				// older messages are left out: see IMAGE_HISTORY_MESSAGES.
				prepareSendMessagesRequest: ({
					id,
					messages: allMessages,
					body,
					trigger,
					messageId,
				}) => ({
					body: {
						...body,
						id,
						messages: keepRecentImages(allMessages),
						trigger,
						messageId,
					},
				}),
				body: () => ({
					...(pageIdRef.current ? { pageId: pageIdRef.current } : {}),
					...(currentPathRef.current
						? { currentPath: currentPathRef.current }
						: {}),
					...(routeParamsRef.current &&
					Object.keys(routeParamsRef.current).length > 0
						? { params: routeParamsRef.current }
						: {}),
				}),
			}),
		[noteId, orgSlug],
	)
	const {
		messages,
		sendMessage,
		status,
		error,
		stop: stopGeneration,
		regenerate,
		addToolOutput,
	} = useChat({
		...(persistKey ? { id: persistKey, messages: persistedMessages } : {}),
		transport,
		onToolCall: ({ toolCall }) => {
			// Interactive navigation tools wait for user confirmation click
			if (
				toolCall.toolName === 'navigateToAppPage' ||
				toolCall.toolName === 'navigateToPage'
			) {
				return
			}
			const handler = onToolCallRef.current
			if (!handler) return
			void (async () => {
				const output = await handler({ toolCall })
				addToolOutputRef.current?.({
					tool: toolCall.toolName,
					toolCallId: toolCall.toolCallId,
					output: output ?? 'ok',
				})
			})()
		},
		sendAutomaticallyWhen: ({ messages }) =>
			lastAssistantMessageIsCompleteWithToolCalls({ messages }),
	})
	addToolOutputRef.current = addToolOutput

	useEffect(() => {
		if (!persistKey || typeof window === 'undefined') return
		try {
			window.sessionStorage.setItem(
				buildPersistStorageKey(persistKey),
				// Images are left out: inline data URLs would fill the storage quota.
				JSON.stringify(keepRecentImages(messages, 0)),
			)
		} catch {
			// sessionStorage may be unavailable; ignore.
		}
	}, [messages, persistKey])

	useEffect(() => {
		if (!persistKey || typeof window === 'undefined') return
		try {
			window.sessionStorage.setItem(
				`ai-chat-ratings:${persistKey}`,
				JSON.stringify(ratings),
			)
		} catch {
			// sessionStorage may be unavailable; the ratings are already saved.
		}
	}, [ratings, persistKey])

	const rateAnswer = useCallback(
		async (messageId: string, value: AnswerFeedbackValue) => {
			if (!feedback) return
			const context = answerContext(messages, messageId)
			if (!context) throw new Error('Answer not found')
			conversationIdRef.current ??= loadConversationId(persistKey)
			await feedback.save({
				conversationId: conversationIdRef.current,
				messageId,
				value,
				context,
			})
			setRatings((current) => ({ ...current, [messageId]: value }))
		},
		[feedback, messages, persistKey],
	)

	const withdrawRating = useCallback(
		async (messageId: string) => {
			if (!feedback) return
			await feedback.withdraw(messageId)
			setRatings((current) => {
				const { [messageId]: ignoredRemoved, ...rest } = current
				return rest
			})
		},
		[feedback],
	)

	const smartSuggestions = useSmartSuggestions(messages, Boolean(noteId))
	const [showFollowUpSuggestions, setShowFollowUpSuggestions] = useState(true)

	// Update suggestions visibility based on input
	useEffect(() => {
		setShowFollowUpSuggestions(input.trim().length === 0)
	}, [input])

	// Auto resize textarea
	useEffect(() => {
		if (textareaRef.current) {
			textareaRef.current.style.height = 'auto'
			textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 160)}px`
		}
	}, [input])

	// Voice input: speech becomes text in the box, never a message by itself.
	const [speechLanguage, setSpeechLanguage] = useState<SpeechLanguage>(() =>
		speechLanguageFor(i18n.locale),
	)
	const inputRef = useRef(input)
	inputRef.current = input
	const getInput = useCallback(() => inputRef.current, [])
	const speech = useSpeechInput({
		policy: voice?.policy ?? 'on-device',
		language: speechLanguage,
		getText: getInput,
		setText: setInput,
		transcribe: voice?.policy === 'cloud' ? voice.transcribe : undefined,
	})
	// What the member is told when they press the microphone and it cannot work.
	const [voiceNotice, setVoiceNotice] = useState<
		'unsupported' | 'on-device' | null
	>(null)
	const speechMessage =
		voiceNotice === 'on-device'
			? _(
					t`Your organization keeps speech on this device, and this browser can't recognise speech on the device. Type your request instead.`,
				)
			: voiceNotice === 'unsupported'
				? _(
						t`Voice input isn't available in this browser. Type your request, or try a recent version of Chrome, Edge or Safari.`,
					)
				: speech.error === 'denied'
					? _(
							t`The microphone is blocked. Allow it in your browser settings to dictate.`,
						)
					: speech.error === 'no-speech'
						? _(t`I didn't hear anything. Press the microphone and try again.`)
						: speech.error === 'failed'
							? _(t`That couldn't be turned into text. Try again, or type it.`)
							: null

	const handleMicrophone = () => {
		setVoiceNotice(null)
		if (speech.state !== 'idle') return
		if (!speech.support.supported) {
			setVoiceNotice(
				speech.support.reason === 'on-device-unavailable'
					? 'on-device'
					: 'unsupported',
			)
			return
		}
		speech.start()
		textareaRef.current?.focus()
	}

	const handleSuggestionClick = (suggestion: string) => {
		setInput(suggestion)
		setShowFollowUpSuggestions(false)
		if (textareaRef.current) {
			textareaRef.current.focus()
			textareaRef.current.style.height = 'auto'
		}
	}

	const isStreaming = status === 'streaming'
	const isSubmitted = status === 'submitted'
	const isBusy = isStreaming || isSubmitted
	// `error` status must still allow sending: a new request clears the error.
	// Not while an image is still being resized: it would be left out.
	const canSend =
		!isBusy &&
		resizing === 0 &&
		(input.trim().length > 0 || attachments.length > 0)
	const lastMessage = messages[messages.length - 1]
	// A stream can finish "successfully" with no assistant content (status
	// goes back to 'ready', not 'error'); treat that as a failed reply. Derived
	// from the last message so it never goes stale.
	const hasEmptyReply =
		status === 'ready' &&
		lastMessage !== undefined &&
		lastMessage.id !== stoppedAtMessageId &&
		!hasReplyContent(lastMessage)
	const hasRequestError = status === 'error' && Boolean(error)
	const hasError = hasRequestError || hasEmptyReply

	useEffect(() => {
		if (refocusInputRef.current && !isBusy) {
			refocusInputRef.current = false
			textareaRef.current?.focus()
		}
	}, [isBusy])

	const sendUserMessage = (text: string, attached: ChatAttachment[]) => {
		const files = attached.map((attachment) => ({
			type: 'file' as const,
			mediaType: attachment.mediaType,
			filename: attachment.name,
			url: attachment.url,
		}))
		// A picture sent alone has no text part: an empty one can be refused.
		if (text.trim().length === 0) {
			void sendMessage({ files })
		} else {
			void sendMessage({ text, ...(files.length > 0 ? { files } : {}) })
		}
	}

	// Send a question handed over from outside once, when the chat is idle.
	const sentPendingMessageRef = useRef(false)
	const onPendingMessageSentRef = useRef(onPendingMessageSent)
	onPendingMessageSentRef.current = onPendingMessageSent
	useEffect(() => {
		if (!pendingMessage) {
			sentPendingMessageRef.current = false
			return
		}
		if (sentPendingMessageRef.current || isBusy) return
		sentPendingMessageRef.current = true
		sendUserMessage(pendingMessage.text, pendingMessage.files ?? [])
		onPendingMessageSentRef.current?.()
	}, [pendingMessage, isBusy, sendMessage])

	const handleRetry = () => {
		refocusInputRef.current = true
		void regenerate()
	}

	const handleFormSubmit = (e: React.FormEvent) => {
		e.preventDefault()
		if (canSend) {
			sendUserMessage(input, attachments)
			setInput('')
			clearAttachments()
			setShowFollowUpSuggestions(false)
			if (textareaRef.current) {
				textareaRef.current.style.height = 'auto'
			}
		}
	}

	const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		// Enter that commits an IME candidate (Pinyin, Japanese, Korean) must not
		// send the half-typed text.
		if (e.nativeEvent.isComposing) return
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault()
			handleFormSubmit(e)
		}
	}

	const isPersonalizedGreeting = userName !== brand.name
	const displayGreeting =
		greeting ||
		(isPersonalizedGreeting ? _(t`Hi, ${userName}`) : _(t`How can I help?`))
	const displaySubtitle =
		subtitle ||
		(noteId
			? _(t`Ask about this note, or tell me where you'd like to go.`)
			: _(t`Notes, navigation, and your site — just ask.`))
	const inputPlaceholder = placeholder || _(t`Ask anything…`)

	const lastIsAssistant = lastMessage?.role === 'assistant'
	const canRegenerate = !isBusy && lastIsAssistant

	const handleConfirmTool = useCallback(
		async (toolCallId: string, toolName: string, input: any) => {
			const handler = onToolCallRef.current
			if (handler) {
				const output = await handler({
					toolCall: {
						toolCallId,
						toolName,
						input,
						args: input,
					},
				})
				addToolOutputRef.current?.({
					tool: toolName,
					toolCallId,
					output: output ?? 'ok',
				})
			}
		},
		[],
	)

	const handleCancelTool = useCallback(
		(toolCallId: string, toolName: string, input: any) => {
			const target =
				input?.title || input?.routeId || input?.pageId || 'destination'
			addToolOutputRef.current?.({
				tool: toolName,
				toolCallId,
				output: `Navigation to ${target} was cancelled by user. Remained on current screen.`,
			})
		},
		[],
	)

	return (
		<div
			className={cn(
				'bg-background relative flex h-full flex-col overflow-hidden',
				className,
			)}
		>
			{/* Conversation or Empty State Area */}
			<div className="relative flex flex-1 overflow-hidden">
				{messages.length === 0 ? (
					<div className="relative flex h-full w-full flex-col items-center justify-center overflow-hidden px-6 py-10 text-center select-none">
						{/* Soft emerald halo behind the star. */}
						<div
							className="bg-primary/20 dark:bg-primary/15 pointer-events-none absolute top-1/2 left-1/2 size-[340px] -translate-x-1/2 -translate-y-1/2 rounded-full blur-3xl"
							aria-hidden="true"
						/>

						{/* 4-point star — the brand mark. */}
						<svg
							viewBox="0 0 64 64"
							fill="none"
							xmlns="http://www.w3.org/2000/svg"
							className="relative mb-6 size-20 drop-shadow-sm"
							aria-hidden="true"
						>
							<defs>
								<linearGradient
									id="ai-chat-star-gradient"
									x1="0%"
									y1="0%"
									x2="100%"
									y2="100%"
								>
									<stop offset="0%" stopColor="#34d399" />
									<stop offset="55%" stopColor="#10b981" />
									<stop offset="100%" stopColor="#0d9488" />
								</linearGradient>
							</defs>
							<path
								d="M32 4C32 19.464 19.464 32 4 32C19.464 32 32 44.536 32 60C32 44.536 44.536 32 60 32C44.536 32 32 19.464 32 4Z"
								fill="url(#ai-chat-star-gradient)"
							/>
						</svg>

						<h1 className="text-foreground text-lg tracking-tight text-balance sm:text-xl">
							{displayGreeting}
						</h1>
						<p className="text-muted-foreground mt-1.5 max-w-sm text-[0.9rem] text-balance">
							{displaySubtitle}
						</p>

						{/* Suggestion pills — soft, centered, floating. */}
						<div className="mt-8 flex w-full max-w-md flex-wrap items-center justify-center gap-2.5">
							{smartSuggestions.map((suggestion, index) => (
								<button
									key={index}
									type="button"
									onClick={() => handleSuggestionClick(suggestion)}
									className={cn(
										'cursor-pointer rounded-full px-4 py-2 text-[0.8125rem] font-medium',
										'bg-muted text-muted-foreground ring-border ring-1',
										'transition-[color,background-color,box-shadow,scale] duration-160 ease-out',
										'hover:bg-accent hover:text-accent-foreground hover:ring-foreground/20',
										'active:scale-[0.97]',
										'focus-visible:ring-primary/40 focus-visible:ring-2 focus-visible:outline-none',
									)}
								>
									{suggestion}
								</button>
							))}
						</div>
					</div>
				) : (
					<Conversation className="flex-1">
						<ConversationContent className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-6 pb-4">
							{messages.map((message) => (
								<Message key={message.id} from={message.role}>
									<MessageContent from={message.role}>
										<MessageContentRenderer
											parts={message.parts}
											isUser={message.role === 'user'}
											onConfirmTool={handleConfirmTool}
											onCancelTool={handleCancelTool}
											resolveDestinationLabel={resolveDestinationLabel}
										/>
										{feedback &&
										message.role === 'assistant' &&
										hasReplyText(message) &&
										!(isBusy && message.id === lastMessage?.id) ? (
											<AnswerFeedback
												key={message.id}
												saved={ratings[message.id] ?? null}
												onSave={(value) => rateAnswer(message.id, value)}
												onWithdraw={() => withdrawRating(message.id)}
											/>
										) : null}
									</MessageContent>
								</Message>
							))}
							{isBusy && (
								<Message from="assistant">
									<MessageContent>
										<div aria-live="polite" className="text-sm">
											<span className="shimmer text-muted-foreground">
												<Trans>One moment…</Trans>
											</span>
										</div>
									</MessageContent>
								</Message>
							)}
							{hasError && (
								<div
									role="alert"
									className="border-destructive/30 bg-destructive/5 flex items-center gap-2.5 rounded-lg border px-3 py-2"
								>
									<Icon
										name="octagon-alert"
										className="text-destructive size-3.5 shrink-0"
									/>
									<p
										id={errorMessageId}
										className="text-destructive min-w-0 flex-1 text-sm"
									>
										{hasRequestError ? (
											<Trans>
												The assistant couldn't reply. Check your connection and
												try again.
											</Trans>
										) : (
											<Trans>The assistant couldn't reply. Try again.</Trans>
										)}
									</p>
									<Button
										type="button"
										variant="outline"
										size="sm"
										aria-describedby={errorMessageId}
										onClick={handleRetry}
										className="shrink-0 text-xs"
									>
										<Trans>Try again</Trans>
									</Button>
								</div>
							)}
						</ConversationContent>
						<ConversationScrollButton className="border-border/80 bg-background/90 hover:border-primary/40 hover:text-primary shadow-sm backdrop-blur-sm" />
					</Conversation>
				)}
			</div>

			{/* Bottom Input Section */}
			<div className="border-border/70 shrink-0 border-t px-3 pt-3 pb-3 sm:px-4 sm:pb-4">
				<div className="mx-auto w-full max-w-3xl">
					{/* Follow-up suggestions if in active chat */}
					{messages.length > 0 &&
						!hasError &&
						showFollowUpSuggestions &&
						smartSuggestions.length > 0 && (
							<div className="-mx-1 mb-2.5">
								<Suggestions className="px-1">
									{smartSuggestions.map((suggestion, index) => (
										<Suggestion
											key={index}
											suggestion={suggestion}
											onClick={handleSuggestionClick}
											variant="outline"
											size="sm"
											className={cn(
												'border-border/70 bg-background/70 text-foreground/80 rounded-full text-xs',
												'transition-[color,background-color,border-color,translate] duration-160',
												'hover:border-primary/40 hover:bg-primary/5 hover:text-foreground hover:-translate-y-px',
											)}
										/>
									))}
								</Suggestions>
							</div>
						)}

					<form
						onSubmit={handleFormSubmit}
						className={cn(
							'group/form relative flex flex-col',
							isBusy && 'opacity-95',
						)}
					>
						<ChatAttachmentList
							attachments={attachments}
							onRemove={(id) => {
								removeAttachment(id)
								// Keep focus in the composer instead of dropping it to the page.
								textareaRef.current?.focus()
							}}
						/>
						{attachmentError ? (
							<p role="status" className="text-destructive px-1 pt-1.5 text-xs">
								<Trans>
									Some images couldn't be added. Use PNG, JPEG, WebP or GIF
									under 10 MB, up to 4 per message.
								</Trans>
							</p>
						) : null}
						{speechMessage ? (
							<p
								role="status"
								className="text-muted-foreground px-1 pt-1.5 text-xs"
							>
								{speechMessage}
							</p>
						) : null}
						<textarea
							ref={textareaRef}
							value={input}
							onChange={(e) => setInput(e.target.value)}
							onKeyDown={handleKeyDown}
							onPaste={handlePaste}
							placeholder={inputPlaceholder}
							rows={1}
							disabled={isBusy}
							aria-label={inputPlaceholder}
							className={cn(
								'text-foreground w-full resize-none bg-transparent px-1 pt-2 pb-1.5 text-[0.95rem] leading-relaxed',
								'placeholder:text-muted-foreground/70 focus:outline-none',
								'disabled:cursor-not-allowed disabled:opacity-60',
							)}
						/>

						<div className="flex items-center gap-0.5 pt-1">
							<input
								ref={fileInputRef}
								type="file"
								accept={ACCEPTED_IMAGE_TYPES}
								multiple
								className="sr-only"
								tabIndex={-1}
								aria-hidden
								onChange={(e) => {
									const files = Array.from(e.currentTarget.files ?? [])
									e.currentTarget.value = ''
									if (files.length > 0) void addFiles(files)
								}}
							/>
							<button
								type="button"
								onClick={() => fileInputRef.current?.click()}
								disabled={isBusy || attachments.length >= MAX_ATTACHMENTS}
								className={cn(
									'text-muted-foreground cursor-pointer rounded-lg p-2',
									'transition-colors duration-160',
									'hover:bg-muted hover:text-foreground',
									'focus-visible:ring-primary/30 focus-visible:ring-2 focus-visible:outline-none',
									'disabled:cursor-not-allowed disabled:opacity-50',
								)}
								title={_(t`Attach an image`)}
								aria-label={_(t`Attach an image`)}
							>
								<Icon name="image" className="size-4" />
							</button>
							{voice ? (
								<>
									<button
										type="button"
										onClick={
											speech.state === 'listening'
												? () => speech.stop()
												: handleMicrophone
										}
										disabled={isBusy || speech.state === 'transcribing'}
										aria-pressed={speech.state === 'listening'}
										className={cn(
											'text-muted-foreground flex cursor-pointer items-center gap-1.5 rounded-lg p-2',
											'transition-colors duration-160',
											'hover:bg-muted hover:text-foreground',
											'focus-visible:ring-primary/30 focus-visible:ring-2 focus-visible:outline-none',
											'disabled:cursor-not-allowed disabled:opacity-50',
											speech.state === 'listening' &&
												'bg-destructive/10 text-destructive hover:text-destructive',
										)}
										title={
											speech.state === 'listening'
												? _(t`Stop and keep the text`)
												: _(t`Speak your request`)
										}
										aria-label={
											speech.state === 'listening'
												? _(t`Stop and keep the text`)
												: _(t`Speak your request`)
										}
									>
										<Icon
											name={speech.state === 'listening' ? 'stop' : 'mic'}
											className="size-4"
										/>
										{speech.state === 'listening' ? (
											<span className="text-xs font-medium">
												<Trans>Stop and keep the text</Trans>
											</span>
										) : null}
									</button>
									{speech.state === 'idle' ? (
										<button
											type="button"
											onClick={() =>
												setSpeechLanguage((current) =>
													current === 'en' ? 'ar' : 'en',
												)
											}
											className={cn(
												'text-muted-foreground cursor-pointer rounded-lg px-2 py-1 text-xs font-medium',
												'hover:bg-muted hover:text-foreground',
												'focus-visible:ring-primary/30 focus-visible:ring-2 focus-visible:outline-none',
											)}
											aria-label={
												speechLanguage === 'en'
													? _(t`Speaking English. Switch to Arabic`)
													: _(t`Speaking Arabic. Switch to English`)
											}
											title={
												speechLanguage === 'en'
													? _(t`Speaking English. Switch to Arabic`)
													: _(t`Speaking Arabic. Switch to English`)
											}
										>
											{speechLanguage === 'en' ? 'EN' : 'ع'}
										</button>
									) : null}
									{speech.state === 'transcribing' ? (
										<span
											role="status"
											className="text-muted-foreground text-xs"
										>
											<Trans>Turning speech into text…</Trans>
										</span>
									) : null}
								</>
							) : null}
							<span className="flex-1" />
							{canRegenerate ? (
								<button
									type="button"
									onClick={() => regenerate()}
									className={cn(
										'text-muted-foreground cursor-pointer rounded-lg p-2',
										'transition-colors duration-160',
										'hover:bg-muted hover:text-foreground',
										'focus-visible:ring-primary/30 focus-visible:ring-2 focus-visible:outline-none',
									)}
									title={_(t`Try another answer`)}
									aria-label={_(t`Try another answer`)}
								>
									<IconRefresh className="size-[18px]" />
								</button>
							) : null}

							<button
								type={isStreaming ? 'button' : 'submit'}
								onClick={
									isStreaming
										? () => {
												setStoppedAtMessageId(lastMessage?.id)
												void stopGeneration()
											}
										: undefined
								}
								disabled={!isStreaming && !canSend}
								aria-label={isStreaming ? _(t`Stop`) : _(t`Send`)}
								className={cn(
									'ml-1 flex size-8 items-center justify-center rounded-full transition-[color,background-color,opacity,scale] duration-160 ease-out',
									'focus-visible:ring-primary/40 focus-visible:ring-2 focus-visible:outline-none',
									isStreaming
										? 'bg-foreground text-background cursor-pointer hover:opacity-90 active:scale-95'
										: canSend
											? 'bg-foreground text-background cursor-pointer hover:opacity-90 active:scale-95'
											: 'bg-muted text-muted-foreground/50 cursor-not-allowed',
								)}
							>
								{isStreaming ? (
									<IconSquare className="size-3" />
								) : isSubmitted ? (
									<Loader size={14} />
								) : (
									<IconArrowUp className="size-4" />
								)}
							</button>
						</div>
					</form>
				</div>
			</div>
		</div>
	)
}
