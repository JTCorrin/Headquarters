import { assertEquals } from 'jsr:@std/assert@1'
import { resolveAssistantUpstreamUrl } from './assistant.ts'

Deno.test('resolveAssistantUpstreamUrl allows valid provider inference paths', () => {
  assertEquals(
    resolveAssistantUpstreamUrl('/api/v1/assistant/llm/openrouter/chat/completions', ''),
    { provider: 'openrouter', url: 'https://openrouter.ai/api/v1/chat/completions' },
  )
  assertEquals(
    resolveAssistantUpstreamUrl('/api/v1/assistant/llm/openai/chat/completions', ''),
    { provider: 'openai', url: 'https://api.openai.com/v1/chat/completions' },
  )
  assertEquals(
    resolveAssistantUpstreamUrl('/api/v1/assistant/llm/openai/responses', ''),
    { provider: 'openai', url: 'https://api.openai.com/v1/responses' },
  )
  assertEquals(
    resolveAssistantUpstreamUrl('/api/v1/assistant/llm/anthropic/messages', ''),
    { provider: 'anthropic', url: 'https://api.anthropic.com/v1/messages' },
  )
  assertEquals(
    resolveAssistantUpstreamUrl(
      '/api/v1/assistant/llm/google/models/gemini-2.0-flash:streamGenerateContent',
      '?alt=sse&key=should-be-stripped',
    ),
    {
      provider: 'google',
      url:
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse',
    },
  )
})

Deno.test('resolveAssistantUpstreamUrl rejects unknown providers and traversal attempts', () => {
  assertEquals(resolveAssistantUpstreamUrl('/api/v1/assistant/llm/openrouter/models', ''), null)
  assertEquals(resolveAssistantUpstreamUrl('/api/v1/assistant/llm/openai/../keys', ''), null)
  assertEquals(
    resolveAssistantUpstreamUrl('/api/v1/assistant/llm/unknown/chat/completions', ''),
    null,
  )
  assertEquals(
    resolveAssistantUpstreamUrl(
      '/api/v1/assistant/llm/google/models/../../foo:generateContent',
      '',
    ),
    null,
  )
})
