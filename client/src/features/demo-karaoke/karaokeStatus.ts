/** 화면에 보이는 진행 안내 한 줄: busy = 처리 중(도는 표시), done = 끝남, error = 실패 */
export interface KaraokeStatus {
  kind: 'busy' | 'done' | 'error'
  text: string
}
