import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../_shared/database.ts'
import { extractBearerToken } from './api-keys.ts'

export type AuthenticatedUserContext = {
  db: SupabaseClient<Database>
  userId: string
  token: string
}

export type VerifyUserAuthResult =
  | { ok: true; context: AuthenticatedUserContext }
  | { ok: false; status: 401 | 500; code: string; message: string }

export type UserAuthEnv = {
  supabaseUrl?: string
  supabaseAnonKey?: string
  supabasePublishableKey?: string
}

export function withCorsHeaders(
  response: Response,
  corsHeaders: Record<string, string>,
): Response {
  const next = new Response(response.body, response)
  for (const [key, value] of Object.entries(corsHeaders)) {
    next.headers.set(key, value)
  }
  return next
}

export function resolveSupabaseAnonKey(env: UserAuthEnv): string | null {
  const anon = env.supabaseAnonKey?.trim()
  if (anon) return anon
  const publishable = env.supabasePublishableKey?.trim()
  if (publishable) return publishable
  return null
}

/**
 * Verifies a user Bearer JWT against Supabase Auth (`auth.getUser(token)`)
 * using standard `SUPABASE_URL` + `SUPABASE_ANON_KEY` (or `SUPABASE_PUBLISHABLE_KEY`).
 *
 * Works identically on self-hosted Supabase (HS256 without JWKS/`kid`), local CLI,
 * and Supabase Cloud (asymmetric JWKS), and honors revoked/deleted sessions.
 */
export async function verifyUserBearerAuth(
  req: Request,
  options: {
    env?: UserAuthEnv
    createSupabaseClient?: (
      url: string,
      key: string,
      token: string,
    ) => SupabaseClient<Database>
  } = {},
): Promise<VerifyUserAuthResult> {
  const token = extractBearerToken(req)
  if (!token || token.startsWith('sb_')) {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid credentials',
    }
  }

  const env: UserAuthEnv = options.env ?? {
    supabaseUrl: Deno.env.get('SUPABASE_URL'),
    supabaseAnonKey: Deno.env.get('SUPABASE_ANON_KEY'),
    supabasePublishableKey: Deno.env.get('SUPABASE_PUBLISHABLE_KEY'),
  }
  const url = env.supabaseUrl?.trim()
  const key = resolveSupabaseAnonKey(env)
  if (!url || !key) {
    return {
      ok: false,
      status: 500,
      code: 'ENV_ERROR',
      message: 'Supabase URL or anon key is not configured',
    }
  }

  const db = options.createSupabaseClient
    ? options.createSupabaseClient(url, key, token)
    : createClient<Database>(url, key, {
      global: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    })

  try {
    const { data, error } = await db.auth.getUser(token)
    const userId = data?.user?.id
    if (error || !userId) {
      return {
        ok: false,
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid credentials',
      }
    }
    return {
      ok: true,
      context: { db, userId, token },
    }
  } catch {
    return {
      ok: false,
      status: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid credentials',
    }
  }
}
