import type { ReactNode } from 'react'
import { TabPanel, Tabs, uiText, type TabItem } from '../../../shared/ui/kit'
import { cx } from '../../../shared/ui/cx'
import styles from './KaraokeView.module.css'

export type KaraokeTab = 'music-room' | 'virtual'

const TAB_IDS = 'karaoke'
const TABS: TabItem<KaraokeTab>[] = [
  { id: 'music-room', label: '음악재생 방' },
  { id: 'virtual', label: '가상음악' },
]

interface KaraokeViewProps {
  tab: KaraokeTab
  onTabChange: (tab: KaraokeTab) => void
  /** 고른 탭의 화면 */
  children: ReactNode
}

/** 노래방(데모) 화면의 틀: 제목 · 탭(음악재생 방 | 가상음악) · 고른 탭의 화면 */
export function KaraokeView({ tab, onTabChange, children }: KaraokeViewProps) {
  return (
    <div className={cx(uiText, styles.page)}>
      <header>
        <h1 className={styles.title}>노래방 (데모)</h1>
        <p className={styles.sub}>음악 재생 방에서 세션별 연습을 하거나, 가상 악보로 연주해보세요</p>
      </header>

      <Tabs touch idBase={TAB_IDS} label="노래방 화면" items={TABS} value={tab} onChange={onTabChange} />
      <TabPanel idBase={TAB_IDS} tab={tab}>
        {children}
      </TabPanel>
    </div>
  )
}
