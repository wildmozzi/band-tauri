import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Avatar, Checkbox, Dialog, Icon, Meter, Notice, Slider, Switch, Tag, UiButton, type MeterHandle } from '../../../../shared/ui/kit'
import { MAX_PERFORMERS } from '../../../../native/engineEnv'
import type { EngineStats } from '../../../../native/engineApi'
import type { PaChannel } from '../../../../native/paView'
import { useHasPerformerLevels, useRoomConnection, useRoomEngineStats, useRoomLevel, useRoomMixer, useRoomPa, useRoomPerform } from '../../state/roomHooks'
import { instrumentInfo, performerName } from '../../roomDetailModel'
import { LevelMeter } from '../LevelMeter'
import { PerformerLevelMeter } from '../PerformerLevelMeter'
import { ChannelStrip } from './ChannelStrip'
import { PerformerMarks } from './PerformerMarks'
import { StripPan, StripToggle } from './StripParts'
import { formatGainDb } from './mixerModel'
import {
  PA_MASTER_TARGET,
  buildPaSeats,
  hideListenNotice,
  listenNoticeHidden,
  mixerTabId,
  paAwayNotice,
  paFaderMax,
  paMeterScale,
  paMismatch,
  paNotice,
  type PaSeat,
} from './paMixerModel'
import { useHeldValue, useSustainedMismatch } from './usePaMixer'
import styles from './PaMixer.module.css'

/** 관객 PA 탭을 쓸 수 있는가: 시그널링이 끊긴 동안에는 조작을 막는다(엔진에 바로 들어갔다가 2초 뒤 되돌아가 방송 소리가 튄다 — 설계 5절) */
function usePaConnected(): boolean {
  return useRoomConnection().signalStatus === 'connected'
}

/**
 * 관객 PA 탭의 머리 아래 한 줄: 방송 담당, "관객 소리 듣기", 기본값으로 — 그리고 안내 한 줄(끊김·전달 안 됨·방송 담당 어긋남).
 * 관객 PA 탭을 보는 동안만 그린다. 탭을 떠나면 듣기를 끄는 일은 useMixerTab이 한다.
 */
export function PaBar() {
  const { pa, commands } = useRoomPa()
  const { clientId } = useRoomConnection()
  const { isPerforming, peerInstruments, broadcasterId, isMonitoringEnabled } = useRoomPerform()
  const connected = usePaConnected()
  const [dialog, setDialog] = useState<'listen' | 'reset' | null>(null)
  const performerCount = Object.keys(peerInstruments).length
  const mismatch = useSustainedMismatch(paMismatch({ performerCount, broadcaster: pa.broadcaster, expected: broadcasterId }))
  const notice = paNotice({ connected, notice: pa.notice, mismatch })
  const receiver = pa.broadcaster ? peerInstruments[pa.broadcaster] : undefined
  const receiverName = !pa.broadcaster ? '없음' : pa.broadcaster === clientId ? '나' : performerName(receiver?.nickname ?? '', pa.broadcaster)

  // 연주를 그만두면 스위치가 사라진다 — 켜 둔 채 남지 않게 끈다(다시 연주를 시작했을 때 관객 소리만 들리는 일을 막는다)
  const listening = pa.listening
  useEffect(() => {
    if (!isPerforming && listening) commands()?.setListening(false)
  }, [isPerforming, listening, commands])

  const listen = (on: boolean) => {
    // 모니터링을 꺼 둔 사람은 듣는 동안 자기 소리가 새로 들린다 — 처음 켤 때 알린다(결정 11)
    if (on && !isMonitoringEnabled && !listenNoticeHidden()) setDialog('listen')
    else commands()?.setListening(on)
  }

  return (
    <>
      <div className={styles.bar} role="group" aria-label="관객 PA 도구">
        <span className={styles.receiver} data-testid="pa-broadcaster">
          {performerCount === 0 ? (
            '연주자가 없습니다 — 연주가 시작되면 채널이 생겨요'
          ) : (
            <>
              방송 담당: <b className={styles.receiverName}>{receiverName}</b>
              {mismatch === 'other' && <Icon name="warning" label="방송 담당이 아닌 앱" className={styles.warnIcon} />}
            </>
          )}
        </span>
        {isPerforming ? (
          <Switch checked={pa.listening} onChange={listen} className={styles.listen}>
            관객 소리 듣기
          </Switch>
        ) : (
          // 연주하지 않는 권한자는 엔진이 없다 — 받고 있는 관람 방송이 곧 관객 소리다
          performerCount > 0 && (
            <span className={styles.listenStatic} title="지금 듣는 방송이 관객에게 들리는 소리입니다">
              방송으로 듣는 중
            </span>
          )
        )}
        <UiButton size="xs" disabled={!connected} onClick={() => setDialog('reset')}>
          기본값으로
        </UiButton>
      </div>
      {notice && (
        <Notice
          tone={notice.tone}
          role={notice.tone === 'bad' ? 'alert' : 'status'}
          title={notice.detail}
          actions={
            notice.dismissable && (
              <UiButton size="xs" onClick={() => commands()?.dismissNotice()}>
                닫기
              </UiButton>
            )
          }
        >
          {notice.text}
        </Notice>
      )}
      {dialog === 'listen' && (
        <ListenNoticeDialog
          onCancel={() => setDialog(null)}
          onConfirm={(hide) => {
            if (hide) hideListenNotice()
            setDialog(null)
            commands()?.setListening(true)
          }}
        />
      )}
      {dialog === 'reset' && (
        <Dialog
          title="관객 PA를 기본값으로"
          size="sm"
          onClose={() => setDialog(null)}
          footer={
            <>
              <UiButton onClick={() => setDialog(null)}>취소</UiButton>
              <UiButton
                variant="primary"
                onClick={() => {
                  setDialog(null)
                  commands()?.reset()
                }}
              >
                기본값으로
              </UiButton>
            </>
          }
        >
          <p className={styles.dialogText}>모든 연주자를 0 dB·가운데·음소거 해제로, 방송 전체 음량을 0 dB로 되돌립니다. 관람자가 듣는 소리가 바로 바뀝니다.</p>
        </Dialog>
      )}
    </>
  )
}

/** 듣기 전 안내(결정 11): 관객 소리에는 내 소리도 들어 있다 — 스피커면 하울링 */
function ListenNoticeDialog({ onConfirm, onCancel }: { onConfirm: (hide: boolean) => void; onCancel: () => void }) {
  const [hide, setHide] = useState(false)
  return (
    <Dialog
      title="관객 소리 듣기"
      size="sm"
      onClose={onCancel}
      footer={
        <>
          <UiButton onClick={onCancel}>취소</UiButton>
          <UiButton variant="primary" onClick={() => onConfirm(hide)}>
            확인
          </UiButton>
        </>
      }
    >
      <p className={styles.dialogText}>관객 소리에는 내 소리도 들어 있습니다. 스피커로 듣고 있다면 하울링이 날 수 있어요.</p>
      <Checkbox checked={hide} onChange={setHide}>
        다시 보지 않기
      </Checkbox>
    </Dialog>
  )
}

/**
 * 내 모니터 탭에 뜨는 관객 PA 안내(세션이 낸 것 — 닫을 수 있다): 갖고 있던 조절 권한이 없어져 탭이 닫혔다,
 * 또는 조작 직후 탭을 옮긴 권한자에게 온 "전달되지 않았습니다"·"늦게 전달됩니다"
 */
export function PaAwayNotice() {
  const { pa, commands } = useRoomPa()
  const notice = paAwayNotice(pa)
  if (!notice) return null
  return (
    <Notice
      tone={notice.tone}
      role={notice.tone === 'bad' ? 'alert' : 'status'}
      actions={
        <UiButton size="xs" onClick={() => commands()?.dismissNotice()}>
          닫기
        </UiButton>
      }
    >
      {notice.text}
    </Notice>
  )
}

/**
 * 관객 PA 믹서: 개인 믹서와 같은 세로 틀(자리 여섯 + 방송 전체)에 관람자에게 들리는 믹스를 놓는다.
 * 채널은 현재 연주자(나 포함 — 내 입력도 PA 채널 하나다)의 음량·좌우·음소거. 값은 스토어의 `pa` 슬라이스, 조작은 `RoomActions.pa()`.
 */
export function PaStrips({ id }: { id?: string }) {
  const { pa, commands } = useRoomPa()
  const { clientId } = useRoomConnection()
  const { isPerforming, peerInstruments } = useRoomPerform()
  const connected = usePaConnected()
  // 연주하지 않는 권한자: 관람 연결로 받은 연주자별 레벨(P2-32)로 채널 막대를 그린다. 오지 않으면(옛 방송 담당 앱) 막대 없음
  const viewerLevels = useHasPerformerLevels()
  const meters = isPerforming ? 'engine' : viewerLevels ? 'viewer' : null
  const set = useCallback((target: string, patch: Partial<PaChannel>) => commands()?.set(target, patch) ?? false, [commands])

  return (
    <div id={id} className={styles.strips} role="tabpanel" aria-labelledby={mixerTabId('pa')}>
      {buildPaSeats(peerInstruments, clientId, pa.channels, MAX_PERFORMERS).map((seat) =>
        seat.kind === 'empty' ? (
          <ChannelStrip key={seat.key} label="빈자리" sub="빈자리" />
        ) : (
          <PaChannelStrip key={seat.peerId} seat={seat} receiving={pa.broadcaster === seat.peerId} meters={meters} disabled={!connected} onSet={set} />
        ),
      )}
      <PaMasterStrip gain={pa.master} listening={pa.listening} disabled={!connected} onGain={(gain) => set(PA_MASTER_TARGET, { gain })} />
    </div>
  )
}

function PaChannelStrip({
  seat,
  receiving,
  meters,
  disabled,
  onSet,
}: {
  seat: Extract<PaSeat, { kind: 'channel' }>
  /** 이 연주자의 앱이 관객 PA 값을 받아 방송에 적용하고 있다 */
  receiving: boolean
  /**
   * 연주자별 레벨을 어디서 아는가: `engine` = 연주 중(내 엔진의 소스 레벨 × PA 게인), `viewer` = 연주하지 않는 권한자가 관람 연결로 받은
   * 값(P2-32 — 방송 담당 엔진이 PA 게인까지 곱해 보낸다), null = 모른다(막대를 그리지 않는다)
   */
  meters: 'engine' | 'viewer' | null
  disabled: boolean
  onSet: (peerId: string, patch: Partial<PaChannel>) => boolean
}) {
  const { peerId, info, isMe, channel } = seat
  const name = isMe ? info.nickname : performerName(info.nickname, peerId)
  const instrument = instrumentInfo(info.instrument).name
  const marks = (
    <PerformerMarks isHost={info.isHost} broadcast={receiving ? '관객 PA를 받아 방송하는 연주자' : null}>
      <Avatar name={name} src={info.avatarUrl} size="sm" />
    </PerformerMarks>
  )
  // 서버가 아직 이 연주자의 채널을 주지 않았다(방금 들어왔다): 이름만
  if (!channel) return <ChannelStrip label={`${name} 관객 PA 채널`} avatar={marks} name={name} sub={instrument} footer="준비 중" />

  return (
    <ChannelStrip
      label={`${name} 관객 PA 채널`}
      tone={isMe ? 'raised' : 'plain'}
      avatar={marks}
      name={name}
      sub={isMe ? `${instrument}, 나` : instrument}
      fader={
        <PaFader
          meter={
            meters === 'engine' ? (
              <PaLevelMeter peerId={peerId} scale={paMeterScale(channel)} label={`${name} 관객 레벨`} />
            ) : meters === 'viewer' ? (
              <PerformerLevelMeter peerId={peerId} orientation="vertical" label={`${name} 관객 레벨`} />
            ) : null
          }
          label={`${name} 관객 음량`}
          gain={channel.gain}
          onGain={(gain) => onSet(peerId, { gain })}
          disabled={disabled || channel.muted}
        />
      }
      value={channel.muted ? '음소거' : formatGainDb(channel.gain)}
      pan={<PaPan name={`${name} 관객`} pan={channel.pan} onPan={(pan) => onSet(peerId, { pan })} disabled={disabled || channel.muted} />}
      action={
        <StripToggle pressed={channel.muted} disabled={disabled} onClick={() => onSet(peerId, { muted: !channel.muted })}>
          음소거
        </StripToggle>
      }
      footer={isMe ? '내 입력' : undefined}
    />
  )
}

/** 맨 오른쪽 "방송 전체": 관람자에게 나가는 믹스 전체의 음량과 방송 레벨. 듣는 중이면 표시가 붙는다 */
function PaMasterStrip({ gain, listening, disabled, onGain }: { gain: number; listening: boolean; disabled: boolean; onGain: (gain: number) => boolean }) {
  return (
    <ChannelStrip
      label="방송 전체 채널"
      tone="raised"
      avatar={<Icon name="broadcast" size={20} className={styles.masterIcon} />}
      name="방송 전체"
      sub="관람자"
      fader={<PaFader meter={<BroadcastLevelMeter />} label="방송 전체 음량" gain={gain} onGain={onGain} disabled={disabled} />}
      value={formatGainDb(gain)}
      action={listening && <Tag tone="accent">듣는 중</Tag>}
    />
  )
}

/** 레벨 막대 + 세로 페이더. 손잡이를 잡고 있는 동안에는 밖에서 온 값으로 덮지 않는다 */
function PaFader({ meter, label, gain, onGain, disabled }: { meter: ReactNode; label: string; gain: number; onGain: (gain: number) => boolean; disabled?: boolean }) {
  const { shown, hold, bind } = useHeldValue(gain)
  return (
    <>
      {meter}
      <span className={styles.held} {...bind}>
        <Slider
          label={label}
          orientation="vertical"
          value={shown}
          max={paFaderMax(Math.max(gain, shown))}
          onChange={(next) => {
            if (onGain(next)) hold(next)
          }}
          valueText={formatGainDb(shown)}
          disabled={disabled}
        />
      </span>
    </>
  )
}

function PaPan({ name, pan, onPan, disabled }: { name: string; pan: number; onPan: (pan: number) => boolean; disabled?: boolean }) {
  const { shown, hold, bind } = useHeldValue(pan)
  return (
    <span className={styles.heldPan} {...bind}>
      <StripPan
        name={name}
        pan={shown}
        onPan={(next) => {
          if (onPan(next)) hold(next)
        }}
        disabled={disabled}
      />
    </span>
  )
}

/** 채널 레벨: 그 연주자의 소스 레벨(게인 전)에 PA 게인을 곱해 그린다(리렌더 없음) */
function PaLevelMeter({ peerId, scale, label }: { peerId: string; scale: number; label: string }) {
  const meter = useRef<MeterHandle>(null)
  const paint = useCallback((level: number) => meter.current?.set(Math.min(1, level * scale)), [scale])
  useRoomLevel(peerId, paint)
  return <Meter ref={meter} orientation="vertical" label={label} />
}

/** 방송 레벨 막대가 새 값까지 가는 시간 — 엔진 통계 간격(500 ms)보다 조금 짧게 */
const PA_LEVEL_GLIDE_MS = 400

const pickPaLevel = (stats: EngineStats | null) => stats?.paLevel ?? null

/** 방송 레벨: 연주 중이면 엔진의 방송 믹스 레벨(`engine_stats.paLevel`), 관람 중이면 받고 있는 방송의 레벨 */
function BroadcastLevelMeter() {
  const paLevel = useRoomEngineStats(pickPaLevel)
  const { remoteAudioMap } = useRoomMixer()
  const meter = useRef<MeterHandle>(null)
  // 엔진 통계는 500 ms마다 온다 — 옆의 채널 막대(수십 ms)처럼 보이게 그 사이를 이어 그린다(값 자체는 더 자주 오지 않는다)
  const drawn = useRef<number | null>(null)
  useEffect(() => {
    if (paLevel === null) {
      drawn.current = null
      return
    }
    const to = Math.min(1, paLevel)
    const from = drawn.current
    if (from === null) {
      drawn.current = to
      meter.current?.set(to)
      return
    }
    const startedAt = performance.now()
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, Math.max(0, (now - startedAt) / PA_LEVEL_GLIDE_MS))
      drawn.current = from + (to - from) * t
      meter.current?.set(drawn.current)
      if (t < 1) frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [paLevel])
  const senderId = Object.keys(remoteAudioMap)[0]
  if (paLevel === null && senderId) return <LevelMeter peerId={senderId} label="방송 레벨" />
  return <Meter ref={meter} orientation="vertical" label="방송 레벨" />
}
