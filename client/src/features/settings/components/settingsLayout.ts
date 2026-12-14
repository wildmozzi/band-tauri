import { createContext } from 'react'

/** 설정을 그리는 자리: 머리글의 오디오 설정 창(dialog) 또는 설정 화면(page) */
export type SettingsLayout = 'dialog' | 'page'

/** 절의 모양(창 안은 줄로 가른 구획, 화면은 면)과 제목 단계(창 h3, 화면 h2)를 정한다 */
export const SettingsLayoutContext = createContext<SettingsLayout>('page')
