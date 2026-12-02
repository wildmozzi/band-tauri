import { useMemo, useState } from 'react'
import { applyPreset, INITIAL_TRACKS, MIX_PRESETS, mixInsights, type MixInsights, type MixParam, type MixTrack } from './mixLogic'

/** 믹스 연습 데모의 상태와 동작. 화면(components/MixLabView)은 이것만 받아 그린다 */
export interface MixLabState {
  tracks: MixTrack[]
  /** 고른 프리셋(처음에는 첫 프리셋이 골라져 있지만 값은 아직 덮지 않았다) */
  selectedPresetId: string
  insights: MixInsights
  setTrackValue: (id: string, key: MixParam, value: number) => void
  applyMixPreset: (presetId: string) => void
}

export function useMixLab(): MixLabState {
  const [tracks, setTracks] = useState<MixTrack[]>(INITIAL_TRACKS)
  const [selectedPresetId, setSelectedPresetId] = useState<string>(MIX_PRESETS[0]?.id ?? '')

  const insights = useMemo(() => mixInsights(tracks), [tracks])

  const setTrackValue = (id: string, key: MixParam, value: number) => {
    setTracks((prev) => prev.map((track) => (track.id === id ? { ...track, [key]: value } : track)))
  }

  const applyMixPreset = (presetId: string) => {
    setSelectedPresetId(presetId)
    const preset = MIX_PRESETS.find((item) => item.id === presetId)
    if (!preset) return
    setTracks((prev) => applyPreset(prev, preset))
  }

  return { tracks, selectedPresetId, insights, setTrackValue, applyMixPreset }
}
