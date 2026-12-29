import { useState, type ReactNode } from 'react'
import { IconButton, Notice, Popover, UiButton } from '../../../shared/ui/kit'
import styles from './PerformerMenu.module.css'

/** 연주자 메뉴 안의 연결 자세히(여러 줄 글) */
export function PerformerMenuDetails({ children }: { children: string }) {
  return <p className={styles.details}>{children}</p>
}

/**
 * 연주자 메뉴(데스크톱 앱은 채널 스트립 오른쪽 위, 웹은 연주자 카드): 연결 자세히(입→귀 추정식·RTT·경로·손실), 에코 측정, (방장) 관람자로 내리기.
 * 연결 자세히와 에코 측정은 연주 중인 데스크톱 앱에서만 넘어온다 — 웹은 방장의 내리기뿐이다.
 * 내리기는 실수로 누르지 않게 같은 팝업에서 한 번 더 확인한다.
 */
export function PerformerMenu({
  name,
  details,
  pathHint,
  onMeasureEcho,
  echoReady = false,
  onDemote,
  touch,
}: {
  name: string
  /** 연결 자세히 자리(`PerformerMenuDetails`) — 메뉴가 열려 있는 동안만 그려진다 */
  details?: ReactNode
  /** 연결 실패·서버 경유 안내 */
  pathHint?: string | null
  /** 에코 측정 대화상자를 연다(내가 연주 중일 때만) */
  onMeasureEcho?: () => void
  /** 연결된 뒤에만 잴 수 있다 */
  echoReady?: boolean
  /** 방장 화면에서만 */
  onDemote?: () => void
  /** 좁은 화면에서 누르는 자리를 키운다(웹) */
  touch?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const change = (next: boolean) => {
    setOpen(next)
    setConfirming(false)
  }

  return (
    <Popover
      open={open}
      onOpenChange={change}
      label={`${name} 메뉴`}
      align="end"
      trigger={(p) => <IconButton {...p} size="xs" icon="more" aria-label={`${name} 메뉴`} touch={touch} />}
    >
      <div className={styles.menu}>
        {pathHint && <p className={styles.hint}>{pathHint}</p>}
        {details}
        {onMeasureEcho && (
          <UiButton
            size="sm"
            disabled={!echoReady}
            title={echoReady ? '에코 측정(네트워크 포함 왕복 지연)' : '연결된 뒤에 잴 수 있습니다'}
            onClick={() => {
              change(false)
              onMeasureEcho()
            }}
          >
            에코 측정
          </UiButton>
        )}
        {onDemote &&
          (confirming ? (
            <Notice
              tone="warn"
              role="alertdialog"
              aria-label="관람자로 내리기 확인"
              className={styles.confirm}
              actions={
                <>
                  <UiButton
                    size="sm"
                    variant="danger"
                    touch={touch}
                    onClick={() => {
                      change(false)
                      onDemote()
                    }}
                  >
                    내리기
                  </UiButton>
                  <UiButton size="sm" touch={touch} onClick={() => setConfirming(false)}>
                    취소
                  </UiButton>
                </>
              }
            >
              {name}님의 연주를 멈추고 관람자로 내릴까요?
            </Notice>
          ) : (
            <UiButton size="sm" touch={touch} onClick={() => setConfirming(true)}>
              관람자로 내리기
            </UiButton>
          ))}
      </div>
    </Popover>
  )
}
