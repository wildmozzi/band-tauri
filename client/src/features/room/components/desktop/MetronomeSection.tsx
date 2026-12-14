import { Checkbox, Icon, IconButton, NumberField, Select, Slider, UiButton, type SelectOption } from '../../../../shared/ui/kit'
import { cx } from '../../../../shared/ui/cx'
import { METRONOME_MAX_BEATS } from '../../../../native/metronomeLogic'
import { OPEN_LATENCY_MEASURE_EVENT } from '../../../../native/loopbackOffsetStore'
import { useMetronomeControls } from '../../hooks/useMetronomeControls'
import styles from './MetronomeSection.module.css'

const BEAT_OPTIONS: SelectOption<string>[] = Array.from({ length: METRONOME_MAX_BEATS }, (_, i) => ({ value: String(i + 1), label: `${i + 1}/4` }))

/**
 * 왼쪽 칸의 공유 메트로놈(P2-3): 빠르기·박자, 방장의 시작/정지·값 고치기, 내 클릭 크기(나만), 출력 지연 보정 안내.
 * 동기 진단 줄은 엔진 진단("자세히")에 있다.
 */
export function MetronomeSection({ isHost }: { isHost: boolean }) {
  const m = useMetronomeControls()

  return (
    <section className={styles.metronome} aria-label="공유 메트로놈">
      <p className={styles.tempo} title="각자 지연을 보정한 클릭을 로컬에서 들려줍니다. 관람 방송·녹음에는 들어가지 않습니다.">
        <span className={styles.bpm}>{m.shownBpm}</span>
        <span className={styles.unit}>
          BPM, {m.shownBeats}/4{m.shownBars ? `, ${m.shownBars}마디만` : ''}
        </span>
      </p>

      {/* 박 수만큼의 칸. 켜져 있으면 첫 박 칸을 강조한다(지금 몇 번째 박인지는 표시하지 않는다) */}
      <div className={styles.beats} aria-hidden="true">
        {Array.from({ length: m.shownBeats }, (_, i) => (
          <span key={i} className={cx(styles.beat, m.running && i === 0 && styles.downbeat)} />
        ))}
      </div>

      {isHost ? (
        <>
          <UiButton
            variant={m.running ? 'secondary' : 'primary'}
            icon={<Icon name={m.running ? 'stop' : 'metronome'} />}
            disabled={!m.canOperate}
            title={m.engineOff ? '엔진이 켜진 뒤에 조작할 수 있습니다' : undefined}
            onClick={m.running ? m.stop : m.start}
          >
            {m.running ? '메트로놈 정지' : '메트로놈 시작'}
          </UiButton>
          <div className={styles.settings}>
            <NumberField label="빠르기(BPM)" value={m.bpm} onChange={m.setBpm} min={m.bpmRange.min} max={m.bpmRange.max} unit="BPM" />
            <Select label="박자" size="sm" value={String(m.beats)} onChange={(v) => m.setBeats(Number(v))} options={BEAT_OPTIONS} />
            <div className={styles.barLimit}>
              <Checkbox checked={m.limitBars} onChange={m.setLimitBars}>
                <span title="켜면 정한 마디만 울리고 멈춥니다(카운트인). 끄면 계속 울립니다.">정한 마디만 울리기</span>
              </Checkbox>
              {m.limitBars && (
                <NumberField label="울릴 마디 수" value={m.bars} onChange={m.setBars} min={m.barsRange.min} max={m.barsRange.max} wide unit="마디" />
              )}
            </div>
            {m.dirty && (
              <UiButton size="sm" disabled={!m.canOperate} onClick={m.start}>
                적용
              </UiButton>
            )}
          </div>
        </>
      ) : (
        !m.running && <p className={styles.hint}>방장이 메트로놈을 켜면 여기서 들립니다.</p>
      )}

      {m.syncNotice && (
        <p className={cx(styles.hint, m.syncFailed && styles.warn)} role="status">
          {m.syncNotice}
        </p>
      )}

      <div className={styles.click}>
        <span className={styles.clickLabel}>클릭 크기 (나만)</span>
        <IconButton
          size="sm"
          icon={m.muted ? 'mute' : 'volume'}
          pressed={m.muted}
          aria-label="클릭 소리 끄기 (나만)"
          onClick={m.toggleMuted}
        />
        <Slider
          label="클릭 크기"
          cap="bar"
          tone="neutral"
          value={m.volume}
          onChange={m.setVolume}
          valueText={`${Math.round(m.volume * 100)}%`}
        />
      </div>

      {m.latency && (
        <p className={styles.hint} data-testid="metronome-latency" data-source={m.latency.source ?? 'none'}>
          {m.latency.text}
          {m.latency.needsMeasure && (
            <>
              {' — '}루프백 측정을 하면 클릭이 더 정확해집니다(연주를 멈춘 뒤).{' '}
              <UiButton
                variant="ghost"
                size="sm"
                className={styles.link}
                onClick={() => window.dispatchEvent(new CustomEvent(OPEN_LATENCY_MEASURE_EVENT))}
              >
                지연 측정 열기
              </UiButton>
            </>
          )}
        </p>
      )}
    </section>
  )
}
