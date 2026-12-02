import { jsonSchema, type UIMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import {
	formatStreamError,
	sanitizeMcpTools,
	sanitizeMessagesForModel,
	sanitizeToolJsonSchema
} from './tools.js';

describe('assistant MCP tool schema sanitization & error formatting', () => {
	it('adds items to bare array schemas, collapses nullable type arrays, and removes null from enums', () => {
		const cleaned = sanitizeToolJsonSchema({
			type: 'object',
			properties: {
				name: { type: 'string' },
				notes: { type: ['string', 'null'] },
				merge_schema: { type: 'array' },
				entity_type: { type: ['string', 'null'], enum: ['client', 'contact', null] },
				lines: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							product_id: { type: ['string', 'null'] }
						}
					}
				}
			},
			required: ['name']
		});

		expect(cleaned).toEqual({
			type: 'object',
			properties: {
				name: { type: 'string' },
				notes: { type: 'string' },
				merge_schema: {
					type: 'array',
					items: { type: 'object', additionalProperties: true }
				},
				entity_type: { type: 'string', enum: ['client', 'contact'] },
				lines: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							product_id: { type: 'string' }
						}
					}
				}
			},
			required: ['name']
		});
	});

	it('rewrites MCP tool inputSchemas and compacts successful MCP outputs while preserving isError payloads', async () => {
		const rawSuccess = {
			content: [{ type: 'text', text: JSON.stringify({ data: [{ id: '1' }] }, null, 2) }],
			structuredContent: { data: [{ id: '1' }] },
			isError: false
		};
		const rawError = {
			content: [{ type: 'text', text: '{"error":{"message":"Validation failed"}}' }],
			structuredContent: { error: { code: 'VALIDATION_ERROR', message: 'Validation failed' } },
			isError: true
		};
		const tools = sanitizeMcpTools({
			create_email_template: {
				description: 'Create template',
				inputSchema: jsonSchema({
					type: 'object',
					properties: { merge_schema: { type: 'array' } }
				}),
				execute: async () => rawSuccess
			},
			failing_tool: {
				description: 'Failing tool',
				inputSchema: jsonSchema({ type: 'object', properties: {} }),
				execute: async () => rawError
			}
		});

		const compacted = await tools.create_email_template.execute?.({}, {} as never);
		expect(compacted).toEqual({
			content: [{ type: 'text', text: '{"data":[{"id":"1"}]}' }],
			isError: false
		});
		const errored = await tools.failing_tool.execute?.({}, {} as never);
		expect(errored).toEqual(rawError);
		expect((tools.create_email_template.inputSchema as { jsonSchema: unknown }).jsonSchema).toEqual(
			{
				type: 'object',
				properties: {
					merge_schema: {
						type: 'array',
						items: { type: 'object', additionalProperties: true }
					}
				}
			}
		);
	});

	it('extracts upstream provider error details from APICallError responseBody', () => {
		const err = Object.assign(new Error('Bad Request'), {
			statusCode: 400,
			responseBody: JSON.stringify({
				error: {
					message: 'Provider returned error',
					metadata: { raw: 'Invalid schema for function create_email_template' }
				}
			})
		});
		expect(formatStreamError(err)).toBe(
			'Provider error (400): Invalid schema for function create_email_template'
		);
	});

	it('preserves active approval-responded parts on the final assistant message', () => {
		const messages: UIMessage[] = [
			{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Record 2 payments' }] },
			{
				id: 'a1',
				role: 'assistant',
				parts: [
					{ type: 'step-start' },
					{
						type: 'dynamic-tool',
						toolName: 'create_payment',
						toolCallId: 'tc-1',
						state: 'approval-responded',
						input: { amount_cents: 1000 },
						approval: { id: 'ap-1', approved: true }
					} as unknown as UIMessage['parts'][number],
					{
						type: 'dynamic-tool',
						toolName: 'create_payment',
						toolCallId: 'tc-2',
						state: 'approval-responded',
						input: { amount_cents: 2000 },
						approval: { id: 'ap-2', approved: true }
					} as unknown as UIMessage['parts'][number]
				]
			}
		];

		const sanitized = sanitizeMessagesForModel(messages);
		expect(sanitized).toEqual(messages);
	});

	it('converts stranded approval-responded, approval-requested, and input-available parts before a later user turn', () => {
		const messages: UIMessage[] = [
			{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Record payments' }] },
			{
				id: 'a1',
				role: 'assistant',
				parts: [
					{ type: 'step-start' },
					{
						type: 'dynamic-tool',
						toolName: 'create_payment',
						toolCallId: 'tc-1',
						state: 'approval-responded',
						input: { amount_cents: 1000 },
						approval: { id: 'ap-1', approved: true }
					} as unknown as UIMessage['parts'][number],
					{
						type: 'dynamic-tool',
						toolName: 'create_payment',
						toolCallId: 'tc-2',
						state: 'approval-responded',
						input: { amount_cents: 2000 },
						approval: { id: 'ap-2', approved: false, reason: 'User declined this action.' }
					} as unknown as UIMessage['parts'][number],
					{
						type: 'dynamic-tool',
						toolName: 'send_invoice',
						toolCallId: 'tc-3',
						state: 'approval-requested',
						input: { id: 'inv-1' },
						approval: { id: 'ap-3' }
					} as unknown as UIMessage['parts'][number],
					{
						type: 'dynamic-tool',
						toolName: 'list_invoices',
						toolCallId: 'tc-4',
						state: 'input-streaming',
						input: {}
					} as unknown as UIMessage['parts'][number]
				]
			},
			{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Try again please' }] }
		];

		const sanitized = sanitizeMessagesForModel(messages);
		const assistantParts = sanitized[1].parts as Array<Record<string, unknown>>;
		// input-streaming dropped, 3 remaining tool parts settled
		expect(assistantParts).toHaveLength(4);
		expect(assistantParts[1].state).toBe('output-error');
		expect(assistantParts[1].approval).toBeUndefined();
		expect(assistantParts[2].state).toBe('output-denied');
		expect(assistantParts[3].state).toBe('output-error');
		expect(String(assistantParts[3].errorText)).toContain('not approved');
	});
});
