import {
	ASSISTANT_EXCERPT_MAX,
	ASSISTANT_MAX_SENSITIVE_TERMS,
	ASSISTANT_MAX_TOOLS,
	guestTermsFromToolOutput,
} from '@repo/common/assistant-feedback'
import { type UIMessage } from '@ai-sdk/react'

/** What a rating carries besides the thumbs: the answer's tools and the exchange. */
export type AnswerContext = {
	tools: string[]
	question: string
	answer: string
	/** Guest values from tool results, so the server can mask the excerpt. Never stored. */
	sensitiveTerms: string[]
}

type ToolPart = {
	type: string
	toolName?: string
	output?: unknown
}

function toolNameOf(part: ToolPart): string | null {
	if (part.type === 'dynamic-tool') return part.toolName ?? null
	if (part.type.startsWith('tool-')) return part.type.slice('tool-'.length)
	return null
}

function textOf(message: UIMessage | undefined): string {
	if (!message) return ''
	return message.parts
		.flatMap((part) => (part.type === 'text' ? [part.text] : []))
		.join('\n')
		.trim()
}

/**
 * The context of one assistant answer: the question that came before it, its
 * text, the names of the tools that ran and the guest values those tools
 * returned. Tool results are read only to be masked; they are not sent.
 */
export function answerContext(
	messages: readonly UIMessage[],
	messageId: string,
): AnswerContext | null {
	const index = messages.findIndex(
		(message) => message.id === messageId && message.role === 'assistant',
	)
	if (index < 0) return null
	const message = messages[index]!
	const tools = new Set<string>()
	const terms = new Set<string>()
	for (const part of message.parts as ToolPart[]) {
		const name = toolNameOf(part)
		if (!name) continue
		tools.add(name)
		for (const term of guestTermsFromToolOutput(part.output)) terms.add(term)
	}
	let question = ''
	for (let before = index - 1; before >= 0; before--) {
		if (messages[before]!.role === 'user') {
			question = textOf(messages[before])
			break
		}
	}
	return {
		tools: [...tools].slice(0, ASSISTANT_MAX_TOOLS),
		question: question.slice(0, ASSISTANT_EXCERPT_MAX * 2),
		answer: textOf(message).slice(0, ASSISTANT_EXCERPT_MAX * 2),
		sensitiveTerms: [...terms].slice(0, ASSISTANT_MAX_SENSITIVE_TERMS),
	}
}
