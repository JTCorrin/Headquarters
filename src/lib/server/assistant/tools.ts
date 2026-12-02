import { jsonSchema, type JSONSchema7, type ToolSet } from 'ai';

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

export function sanitizeMcpTools<T extends ToolSet>(tools: T): T {
	const sanitized: Record<string, ToolSet[string]> = {};
	for (const [name, toolDef] of Object.entries(tools)) {
		const rawSchema =
			toolDef &&
			typeof toolDef === 'object' &&
			'inputSchema' in toolDef &&
			toolDef.inputSchema &&
			typeof toolDef.inputSchema === 'object' &&
			'jsonSchema' in toolDef.inputSchema
				? (toolDef.inputSchema as { jsonSchema?: unknown }).jsonSchema
				: null;

		if (rawSchema && typeof rawSchema === 'object') {
			const cleaned = sanitizeToolJsonSchema(rawSchema) as JSONSchema7;
			sanitized[name] = {
				...toolDef,
				inputSchema: jsonSchema(cleaned)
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
