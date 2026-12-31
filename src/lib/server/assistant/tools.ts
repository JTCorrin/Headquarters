import { isToolUIPart, jsonSchema, type JSONSchema7, type ToolSet, type UIMessage } from 'ai';
import { compactMcpToolOutput } from '$lib/assistant/policy.js';

export { compactMcpToolOutput };

/**
 * Recursively normalizes JSON Schema nodes from MCP tool definitions so every
 * LLM provider backend (OpenAI, OpenRouter, Anthropic, Google Gemini) accepts
 * them without HTTP 400 schema rejection:
 *
 * - Ensures every `type: "array"` schema defines `items`.
 * - Collapses nullable union `type: ["string", "null"]` into `"string"` (optional
 *   properties remain optional; Gemini and several OpenRouter backends reject
 *   array-form `type`).
 * - Removes `null` entries from `enum` arrays.
 */
export function sanitizeToolJsonSchema(node: unknown): Record<string, unknown> {
	if (!node || typeof node !== 'object' || Array.isArray(node)) {
		return { type: 'object', properties: {} };
	}

	const input = node as Record<string, unknown>;
	const out: Record<string, unknown> = {};

	for (const [key, value] of Object.entries(input)) {
		if (key === 'type' && Array.isArray(value)) {
			const nonNull = value.filter((v): v is string => typeof v === 'string' && v !== 'null');
			out.type = nonNull[0] ?? 'string';
			continue;
		}
		if (key === 'enum' && Array.isArray(value)) {
			const cleaned = value.filter((v) => v !== null);
			if (cleaned.length > 0) out.enum = cleaned;
			continue;
		}
		if (key === 'properties' && value && typeof value === 'object' && !Array.isArray(value)) {
			const props: Record<string, unknown> = {};
			for (const [propKey, propSchema] of Object.entries(value as Record<string, unknown>)) {
				props[propKey] = sanitizeToolJsonSchema(propSchema);
			}
			out.properties = props;
			continue;
		}
		if (key === 'items' && value && typeof value === 'object' && !Array.isArray(value)) {
			out.items = sanitizeToolJsonSchema(value);
			continue;
		}
		if (
			key === 'additionalProperties' &&
			value &&
			typeof value === 'object' &&
			!Array.isArray(value)
		) {
			out.additionalProperties = sanitizeToolJsonSchema(value);
			continue;
		}
		out[key] = value;
	}

	if (out.type === 'array' && !out.items) {
		out.items = { type: 'object', additionalProperties: true };
	}

	return out;
}

const SELF_RECURSIVE_TOOLS = new Set(['ask_ai_assistant']);

export function sanitizeMcpTools<T extends ToolSet>(tools: T): T {
	const sanitized: Record<string, ToolSet[string]> = {};
	for (const [name, toolDef] of Object.entries(tools)) {
		if (SELF_RECURSIVE_TOOLS.has(name)) continue;
		const rawSchema =
			toolDef &&
			typeof toolDef === 'object' &&
			'inputSchema' in toolDef &&
			toolDef.inputSchema &&
			typeof toolDef.inputSchema === 'object' &&
			'jsonSchema' in toolDef.inputSchema
				? (toolDef.inputSchema as { jsonSchema?: unknown }).jsonSchema
				: null;

		const rawExecute =
			toolDef &&
			typeof toolDef === 'object' &&
			'execute' in toolDef &&
			typeof toolDef.execute === 'function'
				? (toolDef.execute as (...args: unknown[]) => Promise<unknown>)
				: null;

		const wrappedExecute = rawExecute
			? async (...args: unknown[]) => compactMcpToolOutput(await rawExecute(...args))
			: undefined;

		if (rawSchema && typeof rawSchema === 'object') {
			const cleaned = sanitizeToolJsonSchema(rawSchema) as JSONSchema7;
			sanitized[name] = {
				...toolDef,
				inputSchema: jsonSchema(cleaned),
				...(wrappedExecute ? { execute: wrappedExecute } : {})
			};
		} else if (wrappedExecute) {
			sanitized[name] = {
				...toolDef,
				execute: wrappedExecute
			};
		} else {
			sanitized[name] = toolDef;
		}
	}
	return sanitized as T;
}

/**
 * Extracts a clean, user-facing error message from AI SDK / provider errors
 * (including APICallError response bodies from OpenRouter, OpenAI, Anthropic, Google).
 */
export function formatStreamError(error: unknown): string {
	if (!error) return 'Assistant encountered an error while responding.';

	if (typeof error === 'object' && 'responseBody' in error) {
		const body = (error as { responseBody?: unknown; statusCode?: unknown }).responseBody;
		const status = (error as { statusCode?: unknown }).statusCode;
		if (typeof body === 'string' && body.trim()) {
			try {
				const parsed = JSON.parse(body) as {
					error?: { message?: string; metadata?: { raw?: string } };
					message?: string;
				};
				const detail = parsed?.error?.metadata?.raw || parsed?.error?.message || parsed?.message;
				if (typeof detail === 'string' && detail.trim()) {
					return status ? `Provider error (${status}): ${detail.trim()}` : detail.trim();
				}
			} catch {
				// Fall through to standard Error.message below.
			}
		}
	}

	if (error instanceof Error && error.message.trim()) {
		return error.message.trim();
	}
	return 'Assistant encountered an error while responding.';
}

const STRANDED_APPROVAL_ERROR =
	'Action did not execute because the previous request did not complete.';
const UNAPPROVED_ACTION_ERROR = 'Action was not approved before continuing.';

function isPreliminaryOutputPart(part: Record<string, unknown>): boolean {
	return part.state === 'output-available' && part.preliminary === true;
}

function toErroredToolPart(
	part: Record<string, unknown>,
	errorText: string
): UIMessage['parts'][number] {
	const cleaned: Record<string, unknown> = { ...part };
	delete cleaned.approval;
	delete cleaned.output;
	delete cleaned.preliminary;
	cleaned.state = 'output-error';
	cleaned.errorText = errorText;
	if (!('input' in cleaned) || cleaned.input === undefined) {
		cleaned.input = {};
	}
	return cleaned as unknown as UIMessage['parts'][number];
}

/**
 * Ensures UIMessage history passed to `convertToModelMessages` cannot trigger
 * AI SDK `MissingToolResultsError` (which permanently bricks a thread after a
 * failed approval submission or an abandoned approval prompt).
 *
 * - Preserves `'approval-responded'` parts in the final step of the final
 *   assistant message so `streamText`'s `collectToolApprovals()` executes them.
 * - Drops incomplete `'input-streaming'` parts and converts any stranded
 *   `'approval-responded'`, `'approval-requested'`, `'input-available'`, or
 *   preliminary `'output-available'` parts in earlier messages/steps into clean
 *   `'output-error'` parts so the model sees that those actions did not run.
 */
export function sanitizeMessagesForModel(messages: UIMessage[]): UIMessage[] {
	const lastMessageIndex = messages.length - 1;

	return messages.map((message, messageIndex) => {
		if (
			message.role !== 'assistant' ||
			!Array.isArray(message.parts) ||
			message.parts.length === 0
		) {
			return message;
		}

		const isFinalAssistantMessage = messageIndex === lastMessageIndex;
		const lastStepStartIndex = message.parts.reduce(
			(lastIndex, part, index) => (part.type === 'step-start' ? index : lastIndex),
			-1
		);

		let changed = false;
		const nextParts: UIMessage['parts'] = [];

		for (let partIndex = 0; partIndex < message.parts.length; partIndex++) {
			const part = message.parts[partIndex];
			if (!isToolUIPart(part)) {
				nextParts.push(part);
				continue;
			}

			const rec = part as unknown as Record<string, unknown>;
			const partState = typeof rec.state === 'string' ? rec.state : '';
			const inFinalStep = isFinalAssistantMessage && partIndex > lastStepStartIndex;

			// Preserve active approval responses on the final step of the final assistant message
			// so streamText's collectToolApprovals() executes/denies them on this turn.
			if (inFinalStep && partState === 'approval-responded') {
				nextParts.push(part);
				continue;
			}

			// Fully settled tool parts are always safe to keep as-is.
			if (
				(partState === 'output-available' && !isPreliminaryOutputPart(rec)) ||
				partState === 'output-error' ||
				partState === 'output-denied'
			) {
				nextParts.push(part);
				continue;
			}

			changed = true;

			// Streaming tool inputs never completed a tool-call payload; drop them cleanly.
			if (partState === 'input-streaming') {
				continue;
			}

			// Stranded denied approval in an earlier turn/step becomes a clean output-denied result.
			if (partState === 'approval-responded') {
				const approval = rec.approval as Record<string, unknown> | undefined;
				if (approval && approval.approved === false) {
					nextParts.push({
						...rec,
						state: 'output-denied'
					} as unknown as UIMessage['parts'][number]);
					continue;
				}
				nextParts.push(toErroredToolPart(rec, STRANDED_APPROVAL_ERROR));
				continue;
			}

			if (partState === 'approval-requested') {
				nextParts.push(toErroredToolPart(rec, UNAPPROVED_ACTION_ERROR));
				continue;
			}

			// Stranded 'input-available' or preliminary output without final result.
			nextParts.push(toErroredToolPart(rec, STRANDED_APPROVAL_ERROR));
		}

		return changed ? { ...message, parts: nextParts } : message;
	});
}
