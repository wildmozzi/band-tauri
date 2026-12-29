import { useState } from 'react'
import { Checkbox, Icon, IconButton, NumberField, Popover, RuleLabel, Select, StatusDot, UiButton } from '../../../../shared/ui/kit'
import { RECORD_FORMATS } from '../../../../native/recordLogic'
import { useEngineRecording, type RecordingPeer } from '../../hooks/useEngineRecording'
import { tailPath } from './mixerModel'
import styles from './RecordingSection.module.css'

/**
 * 왼쪽 칸의 합주 녹음(P2-4, 연주 중): 엔진이 내 입력과 연주자별 소리를 따로 저장한다.
 * 녹음 버튼과 상태, 믹스 저장 여부, 파일 형식, 저장 폴더.
 * 방장에게는 녹음 전 카운트인(P2-29 ②)이 더 있다: 켜고 녹음을 누르면 메트로놈 카운트인이 모두에게 들린 뒤 녹음이 시작된다.
 * 다른 연주자는 이 설정이 없고, 누르면 메트로놈과 무관하게 바로 자기 PC에 녹음한다.
 */
export function EngineRecording({ peers, roomTitle, isHost = false, userId = null }: { peers: RecordingPeer[]; roomTitle?: string | null; isHost?: boolean; userId?: string | null }) {
  const r = useEngineRecording(peers, roomTitle, isHost, userId)
  const [helpOpen, setHelpOpen] = useState(false)

  return (
    <section className={styles.recording} aria-label="합주 녹음">
      {/* 새긴 구획 이름(장식 — 구획 이름은 aria-label이 알린다). 낮은 창에서는 줄만 남는다 */}
      <RuleLabel className={styles.cap} aria-hidden="true">
        녹음
      </RuleLabel>
      <div className={styles.options}>
        <Checkbox checked={r.includeMix} onChange={r.setIncludeMix} disabled={r.optionsLocked}>
          <span title="내가 듣는 믹스(볼륨·패닝 반영)도 한 파일로 저장합니다">믹스도 저장</span>
        </Checkbox>
        <Popover
          open={helpOpen}
          onOpenChange={setHelpOpen}
          label="녹음 안내"
          side="top"
          trigger={(p) => <IconButton {...p} size="sm" icon="info" aria-label="녹음 안내" />}
        >
          내 입력과 연주자별 소리를 따로 WAV·FLAC으로 저장합니다(같은 타임라인, 메트로놈 클릭 제외). 끊김(은닉·버림) 구간은 세션 폴더의
          markers.json에 남습니다.
        </Popover>
      </div>
      <Select label="녹음 파일 형식" size="sm" value={r.format} onChange={r.setFormat} options={RECORD_FORMATS} disabled={r.optionsLocked} />
      <div className={styles.folder}>
        <span className={styles.folderPath} title={r.folder ?? undefined}>
          {r.folder ? tailPath(r.folder) : '저장 폴더 확인 중…'}
        </span>
        <IconButton size="sm" icon="folder" aria-label="폴더 변경" onClick={r.pickFolder} disabled={r.optionsLocked} />
      </div>

      {r.canCountIn && (
        <div className={styles.countIn} role="group" aria-label="녹음 전 카운트인">
          <Checkbox checked={r.countIn.enabled} onChange={(enabled) => r.setCountIn({ enabled })} disabled={r.optionsLocked}>
            <span title="녹음을 누르면 메트로놈 카운트인이 모든 연주자에게 들린 뒤 녹음을 시작합니다. 빠르기·박자는 위 메트로놈의 값을 씁니다.">
              녹음 전 카운트인
            </span>
          </Checkbox>
          {r.countIn.enabled && (
            <>
              <NumberField
                label="카운트인 마디 수"
                value={r.countIn.bars}
                onChange={(bars) => r.setCountIn({ bars })}
                min={1}
                max={r.countInMaxBars}
                unit="마디"
                disabled={r.optionsLocked}
              />
              <Checkbox checked={r.countIn.clickDuring} onChange={(clickDuring) => r.setCountIn({ clickDuring })} disabled={r.optionsLocked}>
                <span title="녹음하는 동안에도 클릭이 계속 들립니다. 클릭은 녹음 파일과 방송에 들어가지 않습니다.">녹음 중에도 클릭</span>
              </Checkbox>
            </>
          )}
        </div>
      )}

      {r.warnings.map((w) => (
        <p key={w} className={styles.warning} role="alert">
          {w}
        </p>
      ))}
      {r.notice && <p className={styles.note}>{r.notice}</p>}
      {r.countInLine && (
        <p className={styles.status} role="status">
          <StatusDot status="warn" label="카운트인 중" />
          {r.countInLine}
        </p>
      )}
      {r.statusLine && (
        <p className={styles.status} role="status">
          <StatusDot status="bad" label="녹음 중" />
          {r.statusLine}
        </p>
      )}

      {/* 칸이 스크롤돼도 아래에 붙어 보이는 녹음 단추(P2-29 후속) */}
      <div className={styles.recordBar}>
        <UiButton
          className={styles.recordButton}
          icon={r.recording || r.countingIn ? <Icon name="stop" /> : <Icon name="record" className={styles.recordIcon} />}
          disabled={!r.canToggle}
          title={
            r.recording
              ? '녹음 정지(파일 저장)'
              : r.countingIn
                ? '카운트인을 멈추고 녹음하지 않습니다'
                : r.engineOff
                  ? '엔진이 켜진 뒤에 녹음할 수 있습니다'
                  : '트랙별 녹음 시작'
          }
          onClick={r.toggle}
        >
          {r.recording ? '녹음 정지' : r.countingIn ? '카운트인 취소' : '멀티트랙 녹음'}
        </UiButton>
      </div>
    </section>
  )
}
