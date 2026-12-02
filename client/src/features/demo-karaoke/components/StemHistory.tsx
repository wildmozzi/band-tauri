import { Icon, Notice, Panel, Tag, UiButton } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import type { StemSeparation } from '../musicApi'
import { formatHistoryDate } from '../musicRoomLogic'
import type { MusicRoomState } from '../useMusicRoom'
import { StatusLine } from './StatusLine'
import styles from './StemHistory.module.css'

/** 분리 기록(로그인한 계정): 여닫는 버튼, 목록(불러오는 중·실패·없음), 줄마다 불러오기·삭제 */
export function StemHistory({ history }: { history: MusicRoomState['history'] }) {
  const { open, loading, error, items, loadingStems } = history
  return (
    <div className={styles.history}>
      <UiButton touch className={styles.toggle} aria-expanded={open} disabled={loadingStems} onClick={history.onToggle}>
        {loadingStems ? '불러오는 중...' : open ? '히스토리 닫기' : '이전 분리 결과 보기'}
      </UiButton>

      {open && (
        <Panel as="section" className={styles.panel} aria-labelledby="karaoke-history-title">
          <div className={styles.head}>
            <h3 id="karaoke-history-title" className={styles.title}>
              분리 히스토리
            </h3>
            <UiButton touch size="sm" icon={<Icon name="refresh" />} disabled={loading} onClick={history.onRefresh}>
              새로고침
            </UiButton>
          </div>

          {loading ? (
            <StatusLine status={{ kind: 'busy', text: '분리 기록을 불러오는 중...' }} />
          ) : error ? (
            <Notice tone="bad" role="alert" className={styles.notice}>
              분리 기록을 불러오지 못했습니다. 인터넷 연결을 확인하고 [새로고침]을 눌러 주세요.
            </Notice>
          ) : items.length === 0 ? (
            <p className={styles.empty}>저장된 분리 결과가 없습니다.</p>
          ) : (
            <ul className={styles.list}>
              {items.map((separation) => (
                <HistoryRow key={separation.id} separation={separation} current={history.currentId === separation.id} onLoad={history.onLoad} onDelete={history.onDelete} />
              ))}
            </ul>
          )}
        </Panel>
      )}
    </div>
  )
}

interface HistoryRowProps {
  separation: StemSeparation
  /** 지금 플레이어에 올라 있는 기록 */
  current: boolean
  onLoad: (separation: StemSeparation) => void
  onDelete: (separationId: string) => void
}

/** 기록 한 줄. 줄 어디를 눌러도 불러온다(마우스·손가락) — 키보드는 "불러오기" 버튼으로 */
function HistoryRow({ separation, current, onLoad, onDelete }: HistoryRowProps) {
  return (
    <li className={cx(styles.item, current && styles.current)} aria-current={current || undefined} onClick={() => onLoad(separation)}>
      <div className={styles.info}>
        <span className={styles.name}>{separation.original_filename}</span>
        <span className={styles.meta}>
          <span>{formatHistoryDate(separation.created_at)}</span>
          <span>만료: {formatHistoryDate(separation.expires_at)}</span>
          {current && <Tag tone="accent">불러옴</Tag>}
        </span>
      </div>
      {/* 버튼을 누른 것이 줄 누르기로도 세어지지 않게 */}
      <div className={styles.actions} onClick={(e) => e.stopPropagation()}>
        <UiButton touch size="sm" onClick={() => onLoad(separation)}>
          불러오기
        </UiButton>
        <UiButton touch size="sm" variant="ghost" onClick={() => onDelete(separation.id)}>
          삭제
        </UiButton>
      </div>
    </li>
  )
}
