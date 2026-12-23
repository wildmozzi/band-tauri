import { createClient, SupabaseClient } from '@supabase/supabase-js'

type Env = Record<string, string | undefined>

export interface SupabaseConfig {
  url: string
  serviceKey: string
}

/** SUPABASE_URL / SUPABASE_SERVICE_KEY (#307 10번: 읽기는 composition.readServerConfig가 시작할 때 한 번) */
export function readSupabaseConfig(env: Env = process.env): SupabaseConfig {
  return {
    url: env.SUPABASE_URL || '',
    serviceKey: env.SUPABASE_SERVICE_KEY || '',
  }
}

/**
 * service_role 키로 만든 Supabase 관리자 클라이언트 (서버 전용).
 * URL·키 중 하나라도 없으면 null.
 */
export function createSupabaseAdmin(cfg: SupabaseConfig): SupabaseClient | null {
  return cfg.url && cfg.serviceKey ? createClient(cfg.url, cfg.serviceKey) : null
}
