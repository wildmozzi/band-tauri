import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseTokenVerifier } from '../lib/auth'
import { createPaMixRepository } from '../repositories/paMixRepository'
import { createRoomRepository } from '../repositories/roomRepository'
import { paMixDeps, roomDeps } from './roomDeps'
import type { WsDeps } from './types'

export function supabaseDeps(supabase: SupabaseClient | null, opts: { writeParticipantCounts?: boolean } = {}): WsDeps {
  return {
    hasBackend: !!supabase,
    // HTTP와 같은 검증기(lib/auth, #307 8번). 캐시·IP별 버킷은 signaling/connection이 이걸 감싸 붙인다
    verifyToken: supabaseTokenVerifier(supabase),
    ...roomDeps(supabase ? createRoomRepository(supabase) : null, opts),
    // 관객 PA 저장(P2-30): 주 서버만 쓴다 — 참가자 수 갱신과 같은 스위치(로컬 개발 서버도 운영 DB를 본다)
    ...paMixDeps(supabase ? createPaMixRepository(supabase) : null, { write: opts.writeParticipantCounts ?? true }),
  }
}
