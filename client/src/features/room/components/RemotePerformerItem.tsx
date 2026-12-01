import { useState } from 'react'
import type { PeerInstrument } from '../state/roomHooks'
import { instrumentInfo, performerName } from '../roomDetailModel'
import './RemotePerformerItem.css'

/** 웹 합주실 연주자 목록의 한 줄: 이름·악기·방송 담당 표시, (방장) 관람자로 내리기 */
export function RemotePerformerItem({
  oderId,
  peerInfo,
  isBroadcaster,
  onDemote,
  rowRef,
}: {
  oderId: string
  peerInfo: PeerInstrument
  /** 이 연주자가 관람자 방송 담당인가 */
  isBroadcaster: boolean
  /** 방장 화면에서만: 이 연주자를 관람자로 내린다(P2-9). 확인 단계를 거친 뒤 부른다 */
  onDemote?: () => void
  rowRef: (el: HTMLDivElement | null) => void
}) {
  const instInfo = instrumentInfo(peerInfo.instrument)
  const [confirmDemote, setConfirmDemote] = useState(false)
  const name = performerName(peerInfo.nickname, oderId)

  return (
    <div className="performer-item-wrapper" ref={rowRef}>
      <div className="performer-item active">
        <div className="performer-avatar">
          {peerInfo.isHost && <span className="host-crown">👑</span>}
          <div className="avatar-circle">
            <span>{instInfo.icon}</span>
          </div>
          <span className="live-indicator" />
        </div>
        <div className="performer-info">
          <span className="performer-name">
            {name} {peerInfo.isHost && '(방장)'}
            {isBroadcaster && <span className="broadcast-badge" title="관람자에게 믹스를 송출하는 연주자">📡 방송</span>}
          </span>
          <span className="performer-instrument">{instInfo.name}</span>
        </div>
        {/* 방장: 관람자로 내리기 (P2-9). 실수로 누르지 않게 같은 행에서 한 번 더 확인 */}
        {onDemote && !confirmDemote && (
          <button className="performer-demote-btn" onClick={() => setConfirmDemote(true)} title={`${name}님을 관람자로 내리기`}>
            관람자로 내리기
          </button>
        )}
      </div>
      {onDemote && confirmDemote && (
        <div className="performer-demote-confirm" role="alertdialog" aria-label="관람자로 내리기 확인">
          <span>{name}님의 연주를 멈추고 관람자로 내릴까요?</span>
          <button
            className="performer-demote-yes"
            onClick={() => {
              setConfirmDemote(false)
              onDemote()
            }}
          >
            내리기
          </button>
          <button className="performer-demote-no" onClick={() => setConfirmDemote(false)}>
            취소
          </button>
        </div>
      )}
    </div>
  )
}
