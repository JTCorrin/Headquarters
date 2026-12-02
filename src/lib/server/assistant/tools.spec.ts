import { jsonSchema } from 'ai';
import { describe, expect, it } from 'vitest';
import { formatStreamError, sanitizeMcpTools, sanitizeToolJsonSchema } from './tools.js';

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

	it('rewrites MCP tool inputSchemas in place while preserving execute handlers', () => {
		const execute = async () => ({ ok: true });
		const tools = sanitizeMcpTools({
			create_email_template: {
				description: 'Create template',
				inputSchema: jsonSchema({
					type: 'object',
					properties: { merge_schema: { type: 'array' } }
				}),
				execute
			}
		});

		expect(tools.create_email_template.execute).toBe(execute);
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
});
