import { MAX_PAYLOAD_BYTES } from '../../../native/engineEnv'
import type { CodecKind, FrameMs, ResampleQuality } from '../../../native/engineApi'
import { BUFFER_OPTIONS, FRAME_OPTIONS, RESAMPLE_QUALITY_OPTIONS, bufferMs, estimatePayloadBytes, resolveResampleQuality } from '../../../native/engineConfig'
import { FormField, FormGroup, Select, type SelectOption } from '../../../shared/ui/kit'
import type { AudioSettingsContextType } from '../AudioSettingsContext'
import {
  bufferFrameHint,
  inputChannelOptions,
  parseChannels,
  payloadAllowed,
  resampleQualityHint,
  withLeftInputChannel,
  withRightInputChannel,
  type PayloadPatch,
} from '../audioSettingsView'
import { useTestStat } from '../hooks/useTestStat'
import { selectResamplerQuality } from '../testStatsStore'
import { Hint } from './Hint'
import { SettingsSection } from './SettingsSection'
import styles from './EngineSection.module.css'

type Props = Pick<AudioSettingsContextType, 'config' | 'updateConfig' | 'selectedInputDevice' | 'outputDevices' | 'isTesting' | 'testStats'>

const BUFFER_SELECT: SelectOption<string>[] = BUFFER_OPTIONS.map((b) => ({ value: String(b), label: `${b} samples (~${bufferMs(b)}ms)` }))
const RESAMPLE_SELECT: SelectOption<ResampleQuality>[] = RESAMPLE_QUALITY_OPTIONS.map((o) => ({ value: o.id, label: o.label }))

/** 엔진·네트워크 절: 장치 버퍼, 프레임, 코덱, 채널, 리샘플러, 입력 채널. 패킷이 한도(1200B)를 넘는 조합은 고를 수 없다 */
export function EngineSection({ config, updateConfig, selectedInputDevice, outputDevices, isTesting, testStats }: Props) {
  const reportedQuality = useTestStat(testStats, selectResamplerQuality)
  const allowed = (patch: PayloadPatch) => payloadAllowed(config, patch)
  const payloadBytes = estimatePayloadBytes(config.codec, config.channels, config.frameMs, config.opusBitrate)
  const frameHint = bufferFrameHint(config, selectedInputDevice?.sampleRates)
  // 출력 장치: 고른 것, 없으면(기본 장치) 기본 표시된 것
  const selectedOutputDevice = outputDevices.find((d) => (config.outputDevice ? d.id === config.outputDevice : d.isDefault))
  // 테스트 모니터가 돌면 엔진이 실제로 보고한 품질(같은 설정으로 시작 — 설정을 바꾸면 테스트가 끝난다), 아니면 같은 식으로 예상
  const resampleHint = resampleQualityHint(
    (isTesting ? reportedQuality : undefined) ?? resolveResampleQuality(config),
    (config.resampleQuality ?? 'auto') === 'auto',
    selectedInputDevice?.sampleRates,
    selectedOutputDevice?.sampleRates,
    config.frameMs,
  )

  const frameOptions: SelectOption<string>[] = FRAME_OPTIONS.map((f) => {
    const ok = allowed({ frameMs: f })
    return { value: String(f), label: ok ? `${f}ms` : `${f}ms (이 코덱/채널에서 불가)`, disabled: !ok }
  })
  const pcmOk = allowed({ codec: 'pcm16' })
  const codecOptions: SelectOption<CodecKind>[] = [
    { value: 'opus', label: 'Opus (압축, 대역폭 적음)', disabled: !allowed({ codec: 'opus' }) },
    { value: 'pcm16', label: `PCM16 (비압축, 코덱 지연 없음)${pcmOk ? '' : ' — 현재 프레임에서 불가'}`, disabled: !pcmOk },
  ]
  const stereoOk = allowed({ channels: 2 })
  const channelCountOptions: SelectOption<string>[] = [
    { value: '1', label: '모노' },
    { value: '2', label: `스테레오${stereoOk ? '' : ' — 현재 코덱/프레임에서 불가'}`, disabled: !stereoOk },
  ]
  const inputChannels = inputChannelOptions(selectedInputDevice?.channels)
  const channelSelect = (prefix: string): SelectOption<string>[] => inputChannels.map((ch) => ({ value: String(ch), label: `${prefix}Ch${ch + 1}` }))

  return (
    <SettingsSection title="엔진">
      <FormField layout="row" id="buffer-size" label="장치 버퍼">
        {(control) => (
          <Select {...control} label="장치 버퍼" value={String(config.bufferSize)} options={BUFFER_SELECT} onChange={(v) => updateConfig({ bufferSize: Number(v) })} />
        )}
      </FormField>
      <FormField layout="row" id="frame-ms" label="네트워크 프레임" hint={frameHint && <span data-testid="buffer-frame-hint">{frameHint}</span>}>
        {(control) => (
          <Select
            {...control}
            label="네트워크 프레임"
            value={String(config.frameMs)}
            options={frameOptions}
            onChange={(v) => updateConfig({ frameMs: Number(v) as FrameMs })}
          />
        )}
      </FormField>
      <FormField layout="row" id="codec" label="코덱">
        {(control) => <Select {...control} label="코덱" value={config.codec} options={codecOptions} onChange={(codec) => updateConfig({ codec })} />}
      </FormField>
      <FormField layout="row" id="channels" label="채널">
        {(control) => (
          <Select
            {...control}
            label="채널"
            value={String(config.channels)}
            options={channelCountOptions}
            onChange={(v) => updateConfig({ channels: parseChannels(v) })}
          />
        )}
      </FormField>
      <FormField layout="row" id="resample-quality" label="리샘플러 품질" hint={<span data-testid="resample-quality-hint">{resampleHint}</span>}>
        {(control) => (
          <Select
            {...control}
            label="리샘플러 품질"
            value={config.resampleQuality ?? 'auto'}
            options={RESAMPLE_SELECT}
            onChange={(resampleQuality) => updateConfig({ resampleQuality })}
          />
        )}
      </FormField>
      <Hint tone={payloadBytes > MAX_PAYLOAD_BYTES ? 'bad' : 'sub'} data-testid="payload-hint">
        패킷 페이로드 약 {payloadBytes}B / 최대 {MAX_PAYLOAD_BYTES}B
        {config.codec === 'pcm16' && ' · PCM16 스테레오는 프레임 5ms 이하만 가능'}
      </Hint>

      {config.channels === 1 ? (
        <FormField layout="row" id="input-ch" label="입력 채널">
          {(control) => (
            <Select
              {...control}
              label="입력 채널"
              value={String(config.inputChannels[0])}
              options={channelSelect('')}
              onChange={(v) => updateConfig({ inputChannels: [Number(v)] })}
            />
          )}
        </FormField>
      ) : (
        <FormGroup layout="row" label="입력 채널 (L / R)">
          <div className={styles.pair}>
            <Select
              label="왼쪽 입력 채널"
              value={String(config.inputChannels[0])}
              options={channelSelect('L: ')}
              onChange={(v) => updateConfig({ inputChannels: withLeftInputChannel(config.inputChannels, Number(v)) })}
            />
            <Select
              label="오른쪽 입력 채널"
              value={String(config.inputChannels[1] ?? 1)}
              options={channelSelect('R: ')}
              onChange={(v) => updateConfig({ inputChannels: withRightInputChannel(config.inputChannels, Number(v)) })}
            />
          </div>
        </FormGroup>
      )}
    </SettingsSection>
  )
}
