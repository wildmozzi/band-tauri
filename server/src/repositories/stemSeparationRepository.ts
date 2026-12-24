import type { SupabaseClient } from '@supabase/supabase-js'
import { toRepositoryError } from './errors'

/** stem_separations 행 (006_stem_separations.sql) */
export interface StemSeparationRow {
  id: string
  user_id: string | null
  original_filename: string
  original_file_size: number | null
  storage_folder: string
  vocals_url: string | null
  drums_url: string | null
  bass_url: string | null
  piano_url: string | null
  guitar_url: string | null
  other_url: string | null
  status: string
  created_at?: string
  expires_at?: string
}

export type NewStemSeparation = Omit<StemSeparationRow, 'created_at' | 'expires_at'>

/** stem_separations 테이블 접근 */
export interface StemSeparationRepository {
  /** 미만료 기록 중 파일명이 prefix로 시작하는 것의 original_filename 목록 (userId null이면 익명 기록) */
  findActiveFilenamesByPrefix(userId: string | null, prefix: string, now: Date): Promise<string[]>
  insert(row: NewStemSeparation): Promise<void>
  listCompletedByUser(userId: string, now: Date, limit: number): Promise<StemSeparationRow[]>
  findById(id: string): Promise<StemSeparationRow | null>
  deleteById(id: string): Promise<void>
  /** 만료된 기록 (정리용) */
  listExpired(now: Date): Promise<{ id: string; storage_folder: string | null }[]>
  deleteByIds(ids: string[]): Promise<void>
}

export function createStemSeparationRepository(supabase: SupabaseClient): StemSeparationRepository {
  const table = () => supabase.from('stem_separations')
  return {
    async findActiveFilenamesByPrefix(userId, prefix, now) {
      let q = table()
        .select('original_filename')
        .gt('expires_at', now.toISOString())
        .ilike('original_filename', `${prefix}%`)
      q = userId ? q.eq('user_id', userId) : q.is('user_id', null)
      const { data, error } = await q
      if (error) throw toRepositoryError(error, 'stem_separations.findActiveFilenamesByPrefix')
      return (data ?? []).map((r: { original_filename: string }) => r.original_filename)
    },

    async insert(row) {
      const { error } = await table().insert(row)
      if (error) throw toRepositoryError(error, 'stem_separations.insert')
    },

    async listCompletedByUser(userId, now, limit) {
      const { data, error } = await table()
        .select('*')
        .eq('user_id', userId)
        .eq('status', 'completed')
        .gt('expires_at', now.toISOString())
        .order('created_at', { ascending: false })
        .limit(limit)
      if (error) throw toRepositoryError(error, 'stem_separations.listCompletedByUser')
      return (data ?? []) as StemSeparationRow[]
    },

    async findById(id) {
      const { data, error } = await table().select('*').eq('id', id).maybeSingle()
      // 0행만 "없음"이다. 연결 오류·타임아웃은 던진다 — 예전엔 모두 null이라, 음원 URL 발급이 DB가 잠깐 끊긴 것을
      // "기록이 만료·삭제됨"으로 보고 합주실의 곡을 내렸다(PR #357 리뷰 M1). uuid 형식이 아닌 id(22P02)는 없는 것과 같다
      if (error) {
        if (error.code === '22P02') return null
        throw toRepositoryError(error, 'stem_separations.findById')
      }
      return (data ?? null) as StemSeparationRow | null
    },

    async deleteById(id) {
      const { error } = await table().delete().eq('id', id)
      if (error) throw toRepositoryError(error, 'stem_separations.deleteById')
    },

    async listExpired(now) {
      const { data, error } = await table()
        .select('id, storage_folder')
        .lt('expires_at', now.toISOString())
      if (error) throw toRepositoryError(error, 'stem_separations.listExpired')
      return (data ?? []) as { id: string; storage_folder: string | null }[]
    },

    async deleteByIds(ids) {
      const { error } = await table().delete().in('id', ids)
      if (error) throw toRepositoryError(error, 'stem_separations.deleteByIds')
    },
  }
}
