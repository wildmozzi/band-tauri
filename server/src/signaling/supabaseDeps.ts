import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseTokenVerifier } from '../lib/auth'
import { createRoomRepository } from '../repositories/roomRepository'
import { roomDeps } from './roomDeps'
import type { WsDeps } from './types'

export function supabaseDeps(supabase: SupabaseClient | null, opts: { writeParticipantCounts?: boolean } = {}): WsDeps {
  return {
    hasBackend: !!supabase,
    // HTTP와 같은 검증기(lib/auth, #307 8번). 캐시·IP별 버킷은 signaling/connection이 이걸 감싸 붙인다
    verifyToken: supabaseTokenVerifier(supabase),
    ...roomDeps(supabase ? createRoomRepository(supabase) : null, opts),
  }
}
