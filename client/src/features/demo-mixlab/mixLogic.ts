/** 믹스 연습 데모의 값과 순수 함수 — 훅(useMixLab)과 화면(components)이 같이 쓴다 */

export type MixTrack = {
  id: string
  name: string
  role: string
  volume: number
  pan: number
  fx: number
}

export type MixParam = 'volume' | 'pan' | 'fx'

export type MixPreset = {
  id: string
  name: string
  description: string
  values: Record<string, Partial<Pick<MixTrack, MixParam>>>
}

export type MixInsights = { avgVolume: number; spread: number; fx: number; quality: number }

export const INITIAL_TRACKS: MixTrack[] = [
  { id: 'trk1', name: 'Guitar Glide', role: 'Rhythm', volume: 68, pan: -18, fx: 22 },
  { id: 'trk2', name: 'Velvet Keys', role: 'Harmony', volume: 72, pan: 8, fx: 35 },
  { id: 'trk3', name: 'Pocket Drums', role: 'Backbeat', volume: 64, pan: 12, fx: 12 },
  { id: 'trk4', name: 'Sub Air', role: 'Bass', volume: 58, pan: -6, fx: 18 },
]

export const MIX_PRESETS: MixPreset[] = [
  {
    id: 'wide',
    name: 'Wide Room',
    description: '팬을 넓히고 FX를 강조해 공간감을 확보합니다.',
    values: {
      trk1: { pan: -32, fx: 28 },
      trk2: { pan: 22, volume: 74, fx: 40 },
      trk3: { pan: 10, volume: 66 },
      trk4: { pan: -8, volume: 60 },
    },
  },
  {
    id: 'tight-pocket',
    name: 'Tight Pocket',
    description: '중앙에 에너지를 모아 리듬감을 강조합니다.',
    values: {
      trk1: { pan: -8, volume: 70 },
      trk2: { pan: 6, fx: 18 },
      trk3: { pan: 2, volume: 76 },
      trk4: { pan: -2, volume: 64 },
    },
  },
  {
    id: 'dreamy',
    name: 'Dreamy FX',
    description: 'FX send를 높여 앰비언트 레이어를 만듭니다.',
    values: {
      trk1: { fx: 48 },
      trk2: { fx: 58, pan: 18 },
      trk3: { fx: 32 },
      trk4: { fx: 26, volume: 55 },
    },
  },
]

/** 평균 볼륨·팬 폭·FX와 그로 낸 균형 점수(데모 공식) */
export function mixInsights(tracks: MixTrack[]): MixInsights {
  const avgVolume = tracks.reduce((sum, track) => sum + track.volume, 0) / tracks.length
  const spread = tracks.reduce((sum, track) => sum + Math.abs(track.pan), 0) / tracks.length
  const fx = tracks.reduce((sum, track) => sum + track.fx, 0) / tracks.length
  const quality = Math.round((avgVolume * 0.5 + (50 - Math.abs(25 - spread)) * 0.8 + fx * 0.3) / 2)
  return { avgVolume: Math.round(avgVolume), spread: Math.round(spread), fx: Math.round(fx), quality }
}

/** 프리셋이 정한 값만 덮는다(정하지 않은 트랙·값은 그대로) */
export function applyPreset(tracks: MixTrack[], preset: MixPreset): MixTrack[] {
  return tracks.map((track) => {
    const patch = preset.values[track.id]
    return patch ? { ...track, ...patch } : track
  })
}

/** 팬 표시: 오른쪽 +nR, 왼쪽 -nL, 가운데 C */
export const panLabel = (pan: number) => (pan > 0 ? `+${pan}R` : pan < 0 ? `${pan}L` : 'C')
