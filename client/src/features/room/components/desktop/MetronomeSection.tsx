import { useId, useState } from 'react'
import { Checkbox, Icon, IconButton, NumberField, Popover, RuleLabel, Select, Slider, UiButton, type SelectOption } from '../../../../shared/ui/kit'
import { cx } from '../../../../shared/ui/cx'
import { METRONOME_MAX_BEATS } from '../../../../native/metronomeLogic'
import { COMMON_METERS, meterLabel } from '../../../../native/metronomeMeter'
import type { MetronomeBeatUnit, MetronomeClickSound } from '../../../../native/engineApi'
import { OPEN_LATENCY_MEASURE_EVENT } from '../../../../native/loopbackOffsetStore'
import { useMetronomeControls } from '../../hooks/useMetronomeControls'
import styles from './MetronomeSection.module.css'

const COMMON_METER_VALUES = new Set(COMMON_METERS.map((m) => meterLabel(m.beats, m.unit)))

/**
 * 박자 목록(P2-31): 흔한 박자(2/4·3/4·4/4·5/4·6/8·7/8·12/8)를 맨 위에 두어 바로 고르고, 구분선 아래에 나머지(1/4..16/4, 1/8..16/8).
 * 왼쪽 칸이 좁아(188px) 단추 줄 대신 목록 하나로 둔다 — 칸 높이가 늘지 않게.
 */
const METER_OPTIONS: SelectOption<string>[] = [
  ...COMMON_METERS.map((m) => ({
    value: meterLabel(m.beats, m.unit),
    label: meterLabel(m.beats, m.unit),
  })),
  { value: '-', label: '──', disabled: true },
  ...([4, 8] as const).flatMap((u) =>
    Array.from({ length: METRONOME_MAX_BEATS }, (_, i) => `${i + 1}/${u}`)
      .filter((v) => !COMMON_METER_VALUES.has(v))
      .map((v) => ({ value: v, label: v })),
  ),
]

function parseMeter(v: string): { beats: number; unit: MetronomeBeatUnit } {
  const [b, u] = v.split('/').map(Number)
  return { beats: b, unit: u === 8 ? 8 : 4 }
}

const LEVEL_CLASS = [undefined, styles.group, styles.downbeat] as const

/**
 * 왼쪽 칸의 공유 메트로놈(P2-3): 빠르기·박자, 방장의 시작/정지·값 고치기, 내 클릭 크기(나만). 출력 지연 보정 안내는 클릭 소리 팝업 안(보정이 없으면 단추에 표시).
 * 동기 진단 줄은 엔진 진단("자세히")에 있다.
 */
export function MetronomeSection({ isHost }: { isHost: boolean }) {
  const m = useMetronomeControls()
  const [soundOpen, setSoundOpen] = useState(false)
  const latencyNoteId = useId()
  // '출력 지연 보정: 드라이버 보고 8.4ms' — 값 부분은 한 덩어리로 접는다(좁은 팝업에서 '드라이버 / 보고'로 갈리지 않게)
  const [latencyHead, latencyValue] = m.latency ? splitLatencyText(m.latency.text) : ['', '']

  return (
    <section className={styles.metronome} aria-label="공유 메트로놈">
      {/* 새긴 구획 이름(장식 — 구획 이름은 aria-label이 알린다). 낮은 창에서는 뺀다 */}
      <RuleLabel className={styles.cap} aria-hidden="true">
        메트로놈
      </RuleLabel>
      {/* 표시창(어두운 유리): 점 글꼴 숫자와 박 표시등 */}
      <div className={styles.display}>
        <p className={styles.tempo} title="각자 지연을 보정한 클릭을 로컬에서 들려줍니다. 관람 방송·녹음에는 들어가지 않습니다.">
          <span className={styles.bpm}>{m.shownBpm}</span>
          <span className={styles.unit}>
            BPM, {meterLabel(m.shownBeats, m.shownBeatUnit)}
            {m.shownBars ? `, ${m.shownBars}마디만` : ''}
          </span>
        </p>

        {/* 박 수만큼의 표시등. 강조하는 박(마디 첫 박은 호박색, /8 묶음 첫 박은 신호색)을 켠다 — 정지 중에는 옅게(고르기 전에 묶음 모양을 본다).
            지금 몇 번째 박인지는 표시하지 않는다 */}
        <div className={cx(styles.beats, !m.running && styles.idle)} aria-hidden="true" data-testid="metronome-beats" data-running={m.running}>
          {m.shownLevels.map((level, i) => (
            <span key={i} className={cx(styles.beat, LEVEL_CLASS[level])} data-level={level} />
          ))}
        </div>
      </div>

      {isHost ? (
        <>
          <UiButton
            variant={m.running ? 'secondary' : 'primary'}
            className={styles.mainButton}
            icon={<Icon name={m.running ? 'stop' : 'metronome'} />}
            disabled={!m.canOperate}
            title={m.engineOff ? '엔진이 켜진 뒤에 조작할 수 있습니다' : undefined}
            onClick={m.running ? m.stop : m.start}
          >
            {m.running ? '메트로놈 정지' : '메트로놈 시작'}
          </UiButton>
          <div className={styles.settings}>
            <NumberField label="빠르기(BPM)" value={m.bpm} onChange={m.setBpm} min={m.bpmRange.min} max={m.bpmRange.max} unit="BPM" />
            <Select
              label="박자"
              size="sm"
              value={meterLabel(m.beats, m.beatUnit)}
              title="/8 박자는 BPM이 8분음표(클릭 하나)의 빠르기입니다. 6/8·12/8은 3박씩, 5/8·7/8은 2·3박 묶음의 첫 박을 강조합니다."
              onChange={(v) => {
                const next = parseMeter(v)
                m.setMeter(next.beats, next.unit)
              }}
              options={METER_OPTIONS}
            />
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
        <span className={cx(styles.clickLabel, styles.clickRowLabel)}>클릭 (나만)</span>
        <span className={styles.clickButtons}>
          <Popover
            open={soundOpen}
            onOpenChange={setSoundOpen}
            label="클릭 소리 (나만)"
            side="top"
            align="end"
            className={styles.soundPopup}
            trigger={(p) => (
              <IconButton
                {...p}
                size="sm"
                icon="settings"
                aria-label="클릭 소리 (나만)"
                // 보정이 없으면 단추에 표시를 달아 안에 있는 측정 안내를 찾게 한다
                className={cx(m.latency?.needsMeasure && styles.needsMeasure)}
                {...(m.latency?.needsMeasure && { title: '클릭 소리 (나만) — 출력 지연 보정 없음', 'aria-describedby': latencyNoteId })}
              />
            )}
          >
            {/* 내 클릭 소리·첫 박 강조(P2-31) — 각자 취향. 엔진이 합성하고 관람 방송·녹음에는 들어가지 않는다 */}
            <div className={styles.sound}>
              <span className={styles.clickLabel}>클릭 소리</span>
              <Select
                label="클릭 소리"
                size="sm"
                value={m.sound}
                onChange={(v) => m.setSound(v)}
                options={m.soundOptions as readonly SelectOption<MetronomeClickSound>[]}
              />
              <Checkbox checked={m.accent} onChange={m.setAccent}>
                <span title="끄면 모든 박을 같은 소리로 들려줍니다(나만).">첫 박 강조</span>
              </Checkbox>
              {/* 출력 지연 보정(P2-3c): 실제 엔진은 늘 보내므로 왼쪽 칸에 두면 낮은 창(800×450)에서 녹음 단추를 밀어낸다 — 여기 둔다.
                  엔진 진단("자세히")에도 같은 값이 있다 */}
              {m.latency && (
                <p className={cx(styles.hint, styles.latency)} data-testid="metronome-latency" data-source={m.latency.source ?? 'none'}>
                  {latencyHead} <span className={styles.latencyValue}>{latencyValue}</span>
                  {/* 보정 없음: 낮은 창(800×450)에서도 팝업이 칸 위로 잘리지 않게 안내는 단추 하나로 줄이고 설명은 단추 도움말에 둔다 */}
                  {m.latency.needsMeasure && (
                    <>
                      <br />
                      <UiButton
                        variant="ghost"
                        size="sm"
                        className={styles.link}
                        title="루프백 측정을 하면 클릭이 더 정확해집니다(연주를 멈춘 뒤)."
                        onClick={() => {
                          setSoundOpen(false)
                          window.dispatchEvent(new CustomEvent(OPEN_LATENCY_MEASURE_EVENT))
                        }}
                      >
                        지연 측정 열기
                      </UiButton>
                    </>
                  )}
                </p>
              )}
            </div>
          </Popover>
          {/* 점 표시를 화면 낭독기에도 알린다(title은 마우스로만 보인다). 숨긴 글도 aria-describedby로는 읽힌다 */}
          {m.latency?.needsMeasure && (
            <span id={latencyNoteId} hidden>
              출력 지연 보정 없음
            </span>
          )}
          <IconButton size="sm" icon={m.muted ? 'mute' : 'volume'} pressed={m.muted} aria-label="클릭 소리 끄기 (나만)" onClick={m.toggleMuted} />
        </span>
        <Slider label="클릭 크기" cap="bar" tone="neutral" value={m.volume} onChange={m.setVolume} valueText={`${Math.round(m.volume * 100)}%`} />
      </div>
    </section>
  )
}

/** '머리: 값'을 머리(콜론까지)와 값으로 나눈다. 콜론이 없으면 값 없이 머리만 */
function splitLatencyText(text: string): [string, string] {
  const i = text.indexOf(': ')
  return i < 0 ? [text, ''] : [text.slice(0, i + 1), text.slice(i + 2)]
}
