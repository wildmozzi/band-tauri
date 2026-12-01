import { useState } from 'react'
import { Checkbox, Icon, IconButton, Popover, Select, StatusDot, UiButton } from '../../../../shared/ui/kit'
import { RECORD_FORMATS } from '../../../../native/recordLogic'
import { useEngineRecording, type RecordingPeer } from '../../hooks/useEngineRecording'
import { tailPath } from './mixerModel'
import styles from './RecordingSection.module.css'

/**
 * 왼쪽 칸의 합주 녹음(P2-4, 연주 중): 엔진이 내 입력과 연주자별 소리를 따로 저장한다.
 * 녹음 버튼과 상태, 믹스 저장 여부, 파일 형식, 저장 폴더.
 */
export function EngineRecording({ peers, roomTitle }: { peers: RecordingPeer[]; roomTitle?: string | null }) {
  const r = useEngineRecording(peers, roomTitle)
  const [helpOpen, setHelpOpen] = useState(false)

  return (
    <section className={styles.recording} aria-label="합주 녹음">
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

      {r.warnings.map((w) => (
        <p key={w} className={styles.warning} role="alert">
          {w}
        </p>
      ))}
      {r.notice && <p className={styles.note}>{r.notice}</p>}
      {r.statusLine && (
        <p className={styles.status} role="status">
          <StatusDot status="bad" label="녹음 중" />
          {r.statusLine}
        </p>
      )}

      <UiButton
        icon={r.recording ? <Icon name="stop" /> : <Icon name="record" className={styles.recordIcon} />}
        disabled={!r.canToggle}
        title={r.recording ? '녹음 정지(파일 저장)' : r.engineOff ? '엔진이 켜진 뒤에 녹음할 수 있습니다' : '트랙별 녹음 시작'}
        onClick={r.toggle}
      >
        {r.recording ? '녹음 정지' : '멀티트랙 녹음'}
      </UiButton>
    </section>
  )
}
