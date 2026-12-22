import { describe, expect, it } from 'vitest'
import { backingByText, backingReadiness, backingStatusLabel, backingTime, backingUploadLabel } from './backingModel'

describe('backingModel', () => {
  it('시간은 m:ss', () => {
    expect(backingTime(0)).toBe('0:00')
    expect(backingTime(83 * 48000 + 47999)).toBe('1:23')
    expect(backingTime(605 * 48000)).toBe('10:05')
    expect(backingTime(-5)).toBe('0:00')
  })

  it('마지막 조작: 남은 이름으로, 나는 "내가", 서버가 한 일은 따로 안내하므로 없음', () => {
    const by = (action: string, over = {}) => ({ clientId: 'a', nickname: '서연', action, at: 0, ...over })
    expect(backingByText(by('play'), 'me')).toBe('서연님이 재생함')
    expect(backingByText(by('pause'), 'a')).toBe('내가 일시정지함')
    expect(backingByText(by('seek', { nickname: '' }), 'me')).toBe('연주자님이 위치를 옮김')
    expect(backingByText(by('ended'), 'me')).toBe('곡이 끝났습니다')
    expect(backingByText(by('pause', { reason: 'left' }), 'me')).toBeNull()
    expect(backingByText(by('new-action'), 'me')).toBeNull()
  })

  it('준비: 연주자 수로 세고, 아직인 사람을 이유별로 적는다', () => {
    const performers = ['me', 'a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }))
    expect(backingReadiness({ me: 'ready', a: 'ready', b: 'loading' }, performers, ['c'])).toEqual({
      ready: 2,
      total: 4,
      waiting: '받는 중: B · 앱 업데이트 필요: C',
    })
    // 아직 5초가 안 지났으면 옛 앱인지 모른다 — 받는 중으로
    expect(backingReadiness({ me: 'ready', a: 'error' }, performers.slice(0, 3), []).waiting).toBe('받는 중: B · 받지 못함: A')
    // 나간 사람의 준비 값은 세지 않는다
    expect(backingReadiness({ me: 'ready', gone: 'ready' }, performers.slice(0, 1), [])).toEqual({ ready: 1, total: 1, waiting: null })
  })

  it('상태 글', () => {
    expect(backingStatusLabel('downloading', 0.604)).toBe('받는 중 60%')
    expect(backingStatusLabel('waiting-sync', 1)).toBe('맞추는 중')
    expect(backingStatusLabel('playing', 1)).toBeNull()
    expect(backingUploadLabel({ phase: 'converting', progress: 0.42 })).toBe('변환 중 42%')
    expect(backingUploadLabel({ phase: 'converting', progress: null })).toBe('변환 중')
    expect(backingUploadLabel({ phase: 'uploading', progress: null })).toBe('올리는 중')
  })
})
