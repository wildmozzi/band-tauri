import type { PeerStats } from '../../../native/engineApi'
import { JITTER_MAX_LIMIT_MS, JITTER_PROFILE_DEFAULT, clampJitterProfile, formatPeerJitter, jitterProfileLabel } from '../../../native/engineConfig'
import { FormField, NumberField, Slider } from '../../../shared/ui/kit'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import { peerLabel } from '../audioSettingsView'
import { Hint } from './Hint'
import { Readout, ReadoutItem } from './Readout'
import { SettingsSection } from './SettingsSection'
import styles from './JitterSection.module.css'

/** 피어 한 명의 지터 버퍼 상태로 보이는 값 */
export type JitterPeer = Pick<PeerStats, 'peerId' | 'bufferMs' | 'targetMs' | 'concealPct' | 'corrTimePct'>

type Props = Pick<AudioSettingsContextType, 'config' | 'updateConfig' | 'engineInUse'> & {
  /** 합주 중인 엔진의 피어별 통계(합주 중이 아니면 빈 배열) */
  livePeers: readonly JitterPeer[]
  /** 합주 중인 엔진에 지터 프로필을 바로 적용한다(쓰는 쪽이 디바운스한다) */
  applyJitterProfile: (profile: number) => void
}

/** 지터 버퍼 절: 저지연 ↔ 안정 프로필(합주 중에는 바로 적용), 최소·최대 */
export function JitterSection({ config, updateConfig, engineInUse, livePeers, applyJitterProfile }: Props) {
  const profile = config.jitterProfile ?? JITTER_PROFILE_DEFAULT
  const profileText = jitterProfileLabel(profile)
  return (
    <SettingsSection title="지터 버퍼">
      <FormField
        layout="row"
        id="jitter-profile"
        label="저지연 ↔ 안정"
        hint="저지연: 버퍼를 최소로(가끔 끊김 감수) · 안정: 지터 스파이크에 여유를 더 오래 두고 반복되는 스파이크도 일부 덮음(회선에 따라 지연이 크게 늘 수 있음). 합주 중에도 바로 적용됩니다."
      >
        {(control) => (
          <div className={styles.profile}>
            <Slider
              id={control.id}
              aria-describedby={control['aria-describedby']}
              label="저지연 ↔ 안정"
              min={0}
              max={1}
              step={0.05}
              value={profile}
              valueText={profileText}
              onChange={(value) => {
                const next = clampJitterProfile(value)
                updateConfig({ jitterProfile: next })
                // 합주 중이면 바로 적용. 다음 시작에는 저장된 설정을 쓴다
                if (engineInUse) applyJitterProfile(next)
              }}
            />
            <span className={styles.profileValue}>{profileText}</span>
          </div>
        )}
      </FormField>
      {engineInUse &&
        (livePeers.length === 0 ? (
          <Hint>연결된 피어가 없습니다.</Hint>
        ) : (
          <Readout aria-label="피어별 지터 버퍼 상태">
            {livePeers.map((peer) => (
              <ReadoutItem key={peer.peerId} label={peerLabel(peer)}>
                {formatPeerJitter(peer)}
              </ReadoutItem>
            ))}
          </Readout>
        ))}
      <FormField layout="row" id="jitter-min" label="최소 (0 = 자동)">
        {(control) => (
          <NumberField
            id={control.id}
            aria-describedby={control['aria-describedby']}
            label="지터 버퍼 최소 (0 = 자동)"
            wide
            min={0}
            max={JITTER_MAX_LIMIT_MS}
            step={5}
            unit="ms"
            value={config.jitterMinMs ?? 0}
            onChange={(jitterMinMs) => updateConfig({ jitterMinMs })}
          />
        )}
      </FormField>
      <FormField layout="row" id="jitter-max" label="최대" hint="네트워크가 불안정하면 최대값을 올리고, 지연을 줄이려면 내리세요.">
        {(control) => (
          <NumberField
            id={control.id}
            aria-describedby={control['aria-describedby']}
            label="지터 버퍼 최대"
            wide
            min={10}
            max={JITTER_MAX_LIMIT_MS}
            step={5}
            unit="ms"
            value={config.jitterMaxMs ?? 80}
            onChange={(jitterMaxMs) => updateConfig({ jitterMaxMs })}
          />
        )}
      </FormField>
    </SettingsSection>
  )
}
