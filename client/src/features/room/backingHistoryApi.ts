/**
 * 음원 고르기 대화상자(P2-38)의 "내 음원분리 기록" 목록 — 설계 backing-track-design.md 4절. 노래방 데모(demo-karaoke)를 import하지
 * 않으려고 같은 서버 경로(`/api/music/stem-history`)를 직접 부른다. 데스크톱 연주자 묶음(performerUi)에만 실린다.
 */
import { getApiUrl } from '../../shared/lib/apiUrl'
import { authHeaders } from '../../shared/lib/authHeaders'

const STEM_FIELDS = ['vocals_url', 'drums_url', 'bass_url', 'piano_url', 'guitar_url', 'other_url'] as const

export interface BackingHistoryItem {
  id: string
  title: string
  /** 분리한 시각(ISO) */
  createdAt: string
  /** 트랙(스템) 수 */
  stems: number
  /** 함께 재생에 쓸 수 있는가. 예전 WAV 기록은 쓸 수 없다(서버가 거부한다) */
  usable: boolean
}

/** 서버 행(`stem_separations`) → 목록 항목. 끝나지 않았거나 만료된 기록은 뺀다(서버가 고를 때 "없음"으로 답한다) */
export function backingHistoryOf(rows: unknown, now = Date.now()): BackingHistoryItem[] {
  if (!Array.isArray(rows)) return []
  const items: BackingHistoryItem[] = []
  for (const row of rows as Record<string, unknown>[]) {
    if (!row || typeof row.id !== 'string' || row.status !== 'completed') continue
    if (typeof row.expires_at === 'string' && Date.parse(row.expires_at) <= now) continue
    const urls = STEM_FIELDS.map((f) => row[f]).filter((u): u is string => typeof u === 'string' && u !== '')
    items.push({
      id: row.id,
      title: typeof row.original_filename === 'string' && row.original_filename ? row.original_filename : '제목 없음',
      createdAt: typeof row.created_at === 'string' ? row.created_at : '',
      stems: urls.length,
      usable: urls.length > 0 && !urls.some((u) => /\.wav(\?|$)/i.test(u)),
    })
  }
  return items
}

/** 내 음원분리 기록(최근 것부터). 실패하면 던진다 */
export async function fetchBackingHistory(): Promise<BackingHistoryItem[]> {
  const res = await fetch(`${getApiUrl()}/api/music/stem-history`, { headers: await authHeaders() })
  const body = (await res.json().catch(() => ({}))) as { separations?: unknown }
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return backingHistoryOf(body.separations)
}

/** TanStack Query 키. 계정이 바뀌면 다른 목록이다 */
export const backingHistoryKey = (userId: string | undefined) => ['room', 'backing-history', userId ?? null] as const
