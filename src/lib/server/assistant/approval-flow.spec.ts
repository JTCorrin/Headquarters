import { pipeJsonRender } from '@json-render/core';
import {
	AbstractChat,
	DefaultChatTransport,
	convertToModelMessages,
	createUIMessageStreamResponse,
	dynamicTool,
	jsonSchema,
	lastAssistantMessageIsCompleteWithApprovalResponses,
	stepCountIs,
	streamText,
	toUIMessageStream,
	type LanguageModel,
	type UIMessage
} from 'ai';
import { describe, expect, it } from 'vitest';
import {
	approvalReasonForTool,
	requiresAgentEmailApproval,
	requiresToolApproval
} from '$lib/assistant/policy.js';
import { formatStreamError, sanitizeMessagesForModel } from './tools.js';

class InMemoryChatState {
	messages: UIMessage[] = [];
	status: 'ready' | 'submitted' | 'streaming' | 'error' = 'ready';
	error: Error | undefined = undefined;
	experimental_queuedMessages: UIMessage[] = [];

	setMessages = (messages: UIMessage[]) => {
		this.messages = messages;
	};
	pushMessage = (message: UIMessage) => {
		this.messages.push(message);
	};
	popMessage = () => {
		this.messages.pop();
	};
	replaceMessage = (index: number, message: UIMessage) => {
		this.messages[index] = message;
	};
	snapshot = <T>(thing: T): T => structuredClone(thing);
}

class TestChat extends AbstractChat<UIMessage> {
	constructor(init: Omit<ConstructorParameters<typeof AbstractChat<UIMessage>>[0], 'state'>) {
		super({ ...init, state: new InMemoryChatState() });
	}
}

function makeMockModel(scriptedSteps: Array<Array<Record<string, unknown>>>): {
	model: LanguageModel;
	callCount: () => number;
} {
	let idx = 0;
	const model = {
		specificationVersion: 'v3',
		provider: 'mock',
		modelId: 'mock-model',
		supportedUrls: {},
		async doStream() {
			const chunks = scriptedSteps[Math.min(idx++, scriptedSteps.length - 1)];
			return {
				stream: new ReadableStream({
					start(controller) {
						for (const chunk of chunks) controller.enqueue(chunk);
						controller.close();
					}
				})
			};
		}
	} as unknown as LanguageModel;
	return { model, callCount: () => idx };
}

function textStep(text: string): Array<Record<string, unknown>> {
	return [
		{ type: 'stream-start', warnings: [] },
		{ type: 'response-metadata', id: 'r-text', modelId: 'mock-model', timestamp: new Date() },
		{ type: 'text-start', id: 't-1' },
		{ type: 'text-delta', id: 't-1', delta: text },
		{ type: 'text-end', id: 't-1' },
		{
			type: 'finish',
			finishReason: { unified: 'stop', raw: 'stop' },
			usage: { inputTokens: { total: 5 }, outputTokens: { total: 5 } }
		}
	];
}

function toolCallsStep(
	calls: Array<{ id: string; name: string; input: Record<string, unknown> }>
): Array<Record<string, unknown>> {
	return [
		{ type: 'stream-start', warnings: [] },
		{ type: 'response-metadata', id: 'r-tools', modelId: 'mock-model', timestamp: new Date() },
		...calls.map((call) => ({
			type: 'tool-call',
			toolCallId: call.id,
			toolName: call.name,
			input: JSON.stringify(call.input)
		})),
		{
			type: 'finish',
			finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
			usage: { inputTokens: { total: 5 }, outputTokens: { total: 5 } }
		}
	];
}

function createServerFetch(options: {
	model: LanguageModel;
	tools: Record<string, ReturnType<typeof dynamicTool>>;
	internalMemberEmails?: string[];
	failOnRequest?: (requestNumber: number) => Response | null;
}) {
	let requestCount = 0;
	const internalEmails = options.internalMemberEmails ?? [];
	const fetchImpl: typeof fetch = async (_url, init) => {
		requestCount++;
		const forcedFailure = options.failOnRequest?.(requestCount);
		if (forcedFailure) return forcedFailure;

		const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: UIMessage[] };
		const incoming = Array.isArray(body.messages) ? body.messages : [];
		const sanitized = sanitizeMessagesForModel(incoming);
		const modelMessages = await convertToModelMessages(sanitized, { tools: options.tools });

		const result = streamText({
			model: options.model,
			messages: modelMessages,
			tools: options.tools,
			toolCallConcurrency: 1,
			toolApproval: ({ toolCall }) => {
				if (toolCall.toolName === 'send_agent_email') {
					if (requiresAgentEmailApproval(toolCall.input, internalEmails)) {
						return {
							type: 'user-approval',
							reason: approvalReasonForTool('send_agent_email')
						};
					}
					return undefined;
				}
				if (requiresToolApproval(toolCall.toolName)) {
					return {
						type: 'user-approval',
						reason: approvalReasonForTool(toolCall.toolName)
					};
				}
				return undefined;
			},
			stopWhen: stepCountIs(12)
		});

		const uiStream = toUIMessageStream({
			stream: result.stream,
			tools: options.tools,
			originalMessages: incoming,
			onError: (err) => formatStreamError(err)
		});

		return createUIMessageStreamResponse({
			stream: pipeJsonRender(uiStream)
		});
	};

	return { fetchImpl, getRequestCount: () => requestCount };
}

function getPendingApprovalIds(chat: TestChat): string[] {
	const last = chat.messages.at(-1);
	if (!last) return [];
	return last.parts
		.filter((part) => (part as unknown as Record<string, unknown>).state === 'approval-requested')
		.map((part) => ((part as unknown as Record<string, unknown>).approval as { id: string }).id);
}

async function waitForIdle(chat: TestChat): Promise<void> {
	for (let i = 0; i < 60; i++) {
		if (chat.status === 'ready' || chat.status === 'error') {
			await new Promise((r) => setTimeout(r, 10));
			if (chat.status === 'ready' || chat.status === 'error') return;
		}
		await new Promise((r) => setTimeout(r, 10));
	}
}

describe('assistant multi-tool approval & recovery flow', () => {
	it('executes multiple approved create_payment calls sequentially without overlap', async () => {
		const timeline: string[] = [];
		let activeCount = 0;
		let maxConcurrent = 0;

		const tools = {
			create_payment: dynamicTool({
				description: 'Create payment',
				inputSchema: jsonSchema({
					type: 'object',
					properties: { amount_cents: { type: 'integer' } },
					required: ['amount_cents']
				}),
				execute: async (input) => {
					const amount = (input as { amount_cents: number }).amount_cents;
					activeCount++;
					maxConcurrent = Math.max(maxConcurrent, activeCount);
					timeline.push(`start:${amount}`);
					await new Promise((r) => setTimeout(r, 15));
					timeline.push(`end:${amount}`);
					activeCount--;
					return { content: [{ type: 'text', text: `created ${amount}` }], isError: false };
				}
			})
		};

		const { model } = makeMockModel([
			toolCallsStep([
				{ id: 'tc-1', name: 'create_payment', input: { amount_cents: 1000 } },
				{ id: 'tc-2', name: 'create_payment', input: { amount_cents: 2500 } },
				{ id: 'tc-3', name: 'create_payment', input: { amount_cents: 5000 } }
			]),
			textStep('Recorded all 3 payments.')
		]);

		const { fetchImpl } = createServerFetch({ model, tools });
		const chat = new TestChat({
			transport: new DefaultChatTransport({ api: '/api/assistant/chat', fetch: fetchImpl }),
			sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses
		});

		await chat.sendMessage({ text: 'Log all three payments' });
		const approvalIds = getPendingApprovalIds(chat);
		expect(approvalIds).toHaveLength(3);

		for (const id of approvalIds) {
			await chat.addToolApprovalResponse({ id, approved: true });
		}
		await waitForIdle(chat);

		expect(chat.status).toBe('ready');
		expect(maxConcurrent).toBe(1);
		expect(timeline).toEqual([
			'start:1000',
			'end:1000',
			'start:2500',
			'end:2500',
			'start:5000',
			'end:5000'
		]);
		const finalAssistant = chat.messages.at(-1)!;
		const completedTools = finalAssistant.parts.filter(
			(p) => (p as unknown as Record<string, unknown>).state === 'output-available'
		);
		expect(completedTools).toHaveLength(3);
	});

	it('handles mixed approve and deny decisions in the same step', async () => {
		const executed: number[] = [];
		const tools = {
			create_payment: dynamicTool({
				description: 'Create payment',
				inputSchema: jsonSchema({
					type: 'object',
					properties: { amount_cents: { type: 'integer' } },
					required: ['amount_cents']
				}),
				execute: async (input) => {
					const amount = (input as { amount_cents: number }).amount_cents;
					executed.push(amount);
					return { content: [{ type: 'text', text: `created ${amount}` }], isError: false };
				}
			})
		};

		const { model } = makeMockModel([
			toolCallsStep([
				{ id: 'tc-1', name: 'create_payment', input: { amount_cents: 1000 } },
				{ id: 'tc-2', name: 'create_payment', input: { amount_cents: 2500 } }
			]),
			textStep('Recorded the first payment and skipped the second.')
		]);

		const { fetchImpl } = createServerFetch({ model, tools });
		const chat = new TestChat({
			transport: new DefaultChatTransport({ api: '/api/assistant/chat', fetch: fetchImpl }),
			sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses
		});

		await chat.sendMessage({ text: 'Log both payments' });
		const [firstId, secondId] = getPendingApprovalIds(chat);
		await chat.addToolApprovalResponse({ id: firstId, approved: true });
		await chat.addToolApprovalResponse({
			id: secondId,
			approved: false,
			reason: 'User declined this action.'
		});
		await waitForIdle(chat);

		expect(chat.status).toBe('ready');
		expect(executed).toEqual([1000]);
		const parts = chat.messages.at(-1)!.parts as Array<Record<string, unknown>>;
		expect(parts.find((p) => p.toolCallId === 'tc-1')?.state).toBe('output-available');
		expect(parts.find((p) => p.toolCallId === 'tc-2')?.state).toBe('output-denied');
	});

	it('recovers from a failed approval submission via retry (sendMessage(undefined))', async () => {
		const executed: number[] = [];
		const tools = {
			create_payment: dynamicTool({
				description: 'Create payment',
				inputSchema: jsonSchema({
					type: 'object',
					properties: { amount_cents: { type: 'integer' } },
					required: ['amount_cents']
				}),
				execute: async (input) => {
					const amount = (input as { amount_cents: number }).amount_cents;
					executed.push(amount);
					return { content: [{ type: 'text', text: `created ${amount}` }], isError: false };
				}
			})
		};

		const { model } = makeMockModel([
			toolCallsStep([
				{ id: 'tc-1', name: 'create_payment', input: { amount_cents: 1000 } },
				{ id: 'tc-2', name: 'create_payment', input: { amount_cents: 2000 } }
			]),
			textStep('Both payments recorded after retry.')
		]);

		const { fetchImpl } = createServerFetch({
			model,
			tools,
			failOnRequest: (n) =>
				n === 2
					? new Response(JSON.stringify({ error: { message: 'Temporary 502 error' } }), {
							status: 502,
							headers: { 'content-type': 'application/json' }
						})
					: null
		});

		const chat = new TestChat({
			transport: new DefaultChatTransport({ api: '/api/assistant/chat', fetch: fetchImpl }),
			sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
			onError: () => {}
		});

		await chat.sendMessage({ text: 'Log both payments' });
		const approvalIds = getPendingApprovalIds(chat);
		for (const id of approvalIds) {
			await chat.addToolApprovalResponse({ id, approved: true });
		}
		await waitForIdle(chat);

		// First submission failed; nothing ran yet
		expect(chat.status).toBe('error');
		expect(executed).toEqual([]);

		// Retrying with sendMessage(undefined) runs all approved tools cleanly
		await chat.sendMessage(undefined);
		await waitForIdle(chat);

		expect(chat.status).toBe('ready');
		expect(executed).toEqual([1000, 2000]);
	});

	it('recovers cleanly when the user sends a new follow-up message after an approval request fails', async () => {
		const tools = {
			create_payment: dynamicTool({
				description: 'Create payment',
				inputSchema: jsonSchema({
					type: 'object',
					properties: { amount_cents: { type: 'integer' } },
					required: ['amount_cents']
				}),
				execute: async () => ({ content: [{ type: 'text', text: 'ok' }], isError: false })
			})
		};

		const { model } = makeMockModel([
			toolCallsStep([
				{ id: 'tc-1', name: 'create_payment', input: { amount_cents: 1000 } },
				{ id: 'tc-2', name: 'create_payment', input: { amount_cents: 2000 } }
			]),
			textStep('Recovered! Those previous payments did not run—shall I try again?')
		]);

		const { fetchImpl } = createServerFetch({
			model,
			tools,
			failOnRequest: (n) =>
				n === 2
					? new Response(JSON.stringify({ error: { message: 'Provider timeout' } }), {
							status: 502,
							headers: { 'content-type': 'application/json' }
						})
					: null
		});

		const chat = new TestChat({
			transport: new DefaultChatTransport({ api: '/api/assistant/chat', fetch: fetchImpl }),
			sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
			onError: () => {}
		});

		await chat.sendMessage({ text: 'Log both payments' });
		for (const id of getPendingApprovalIds(chat)) {
			await chat.addToolApprovalResponse({ id, approved: true });
		}
		await waitForIdle(chat);
		expect(chat.status).toBe('error');

		// Previously this threw MissingToolResultsError and permanently bricked the thread.
		await chat.sendMessage({ text: 'Did those payments go through?' });
		await waitForIdle(chat);

		expect(chat.status).toBe('ready');
		expect(chat.error).toBeUndefined();
		const lastText = chat.messages
			.at(-1)!
			.parts.filter((p): p is { type: 'text'; text: string } => p.type === 'text')
			.map((p) => p.text)
			.join('');
		expect(lastText).toContain('Recovered!');
	});

	it('recovers cleanly when the user abandons partial approvals and sends a new message', async () => {
		const tools = {
			create_payment: dynamicTool({
				description: 'Create payment',
				inputSchema: jsonSchema({
					type: 'object',
					properties: { amount_cents: { type: 'integer' } },
					required: ['amount_cents']
				}),
				execute: async () => ({ content: [{ type: 'text', text: 'ok' }], isError: false })
			})
		};

		const { model } = makeMockModel([
			toolCallsStep([
				{ id: 'tc-1', name: 'create_payment', input: { amount_cents: 1000 } },
				{ id: 'tc-2', name: 'create_payment', input: { amount_cents: 2000 } }
			]),
			textStep('No problem, cancelled those drafts.')
		]);

		const { fetchImpl } = createServerFetch({ model, tools });
		const chat = new TestChat({
			transport: new DefaultChatTransport({ api: '/api/assistant/chat', fetch: fetchImpl }),
			sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses
		});

		await chat.sendMessage({ text: 'Log both payments' });
		const [firstId] = getPendingApprovalIds(chat);
		// User approves only the first tool, then types a new message instead of deciding the second.
		await chat.addToolApprovalResponse({ id: firstId, approved: true });
		await chat.sendMessage({ text: 'Actually never mind, skip both.' });
		await waitForIdle(chat);

		expect(chat.status).toBe('ready');
		expect(chat.error).toBeUndefined();
	});

	it('auto-sends send_agent_email to internal org members and gates external recipients behind approval', async () => {
		const sentTo: string[][] = [];
		const tools = {
			send_agent_email: dynamicTool({
				description: 'Send agent email',
				inputSchema: jsonSchema({
					type: 'object',
					properties: {
						to: { type: 'array', items: { type: 'string' } },
						subject: { type: 'string' },
						body_text: { type: 'string' }
					},
					required: ['to', 'subject', 'body_text']
				}),
				execute: async (input) => {
					const to = (input as { to: string[] }).to;
					sentTo.push(to);
					return {
						content: [{ type: 'text', text: JSON.stringify({ sent: true, to }) }],
						isError: false
					};
				}
			})
		};

		// Turn 1: internal colleague -> auto-executes without approval
		const { model } = makeMockModel([
			toolCallsStep([
				{
					id: 'tc-internal',
					name: 'send_agent_email',
					input: { to: ['alice@acme.test'], subject: 'Summary', body_text: 'All clear' }
				}
			]),
			textStep('Sent to Alice!'),
			// Turn 2: external client -> requires inline approval
			toolCallsStep([
				{
					id: 'tc-external',
					name: 'send_agent_email',
					input: { to: ['client@external.com'], subject: 'Update', body_text: 'Hello' }
				}
			]),
			textStep('Sent to client after approval.')
		]);

		const { fetchImpl } = createServerFetch({
			model,
			tools,
			internalMemberEmails: ['alice@acme.test', 'bob@acme.test']
		});
		const chat = new TestChat({
			transport: new DefaultChatTransport({ api: '/api/assistant/chat', fetch: fetchImpl }),
			sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses
		});

		await chat.sendMessage({ text: 'Email Alice the summary' });
		await waitForIdle(chat);
		expect(getPendingApprovalIds(chat)).toHaveLength(0);
		expect(sentTo).toEqual([['alice@acme.test']]);

		await chat.sendMessage({ text: 'Email client@external.com an update' });
		await waitForIdle(chat);
		const externalApprovals = getPendingApprovalIds(chat);
		expect(externalApprovals).toHaveLength(1);
		expect(sentTo).toEqual([['alice@acme.test']]);

		await chat.addToolApprovalResponse({ id: externalApprovals[0], approved: true });
		await waitForIdle(chat);
		expect(sentTo).toEqual([['alice@acme.test'], ['client@external.com']]);
	});
});
