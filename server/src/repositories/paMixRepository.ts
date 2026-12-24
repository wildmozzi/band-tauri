import type { SupabaseClient } from '@supabase/supabase-js'
import { toRepositoryError } from './errors'

/**
 * 관객 PA 믹스 저장 (P2-30, 설계 docs/overhaul/audience-pa-design.md 1.1·1.3절, 마이그레이션 017 `room_pa_mix`).
 * 방 하나에 행 하나. 서버(service_role)만 읽고 쓴다 — 클라이언트는 이 테이블에 닿지 못한다.
 */

/** 채널 하나. gain 0..4(선형, 1 = 0 dB), pan −1..1 */
export interface StoredPaChannel {
  gain: number
  pan: number
  muted: boolean
}

/** 저장되는 믹스(JSONB). 열쇠는 userId. 기본값인 채널은 저장하지 않는다 */
export interface StoredPaMix {
  v: 1
  master: { gain: number }
  channels: Record<string, StoredPaChannel>
}

export interface PaMixRepository {
  /**
   * 그 방의 저장된 믹스(JSONB 그대로 — 모양 검사는 쓰는 쪽이 한다). 행이 없으면 null.
   * 테이블이 없으면(017 전) StoreUnavailableError, 그 밖의 DB 오류는 RepositoryError로 throw
   */
  find(roomId: string): Promise<unknown | null>
  /** 방의 믹스를 덮어쓴다. userId = 마지막으로 바꾼 사람(없으면 null). 오류는 find와 같다 */
  upsert(roomId: string, mix: StoredPaMix, userId: string | null): Promise<void>
}

export function createPaMixRepository(supabase: SupabaseClient): PaMixRepository {
  return {
    async find(roomId) {
      const { data, error } = await supabase
        .from('room_pa_mix')
        .select('mix')
        .eq('room_id', roomId)
        .maybeSingle()
      if (error) throw toRepositoryError(error, 'room_pa_mix.find')
      return (data as { mix?: unknown } | null)?.mix ?? null
    },

    async upsert(roomId, mix, userId) {
      const { error } = await supabase
        .from('room_pa_mix')
        .upsert({ room_id: roomId, mix, updated_by: userId, updated_at: new Date().toISOString() }, { onConflict: 'room_id' })
      if (error) throw toRepositoryError(error, 'room_pa_mix.upsert')
    },
  }
}
