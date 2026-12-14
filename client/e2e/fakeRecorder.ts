import type { Page } from '@playwright/test'

/**
 * 녹음 데모(/recording)용 가짜 마이크와 MediaRecorder. 페이지가 뜨기 전에 건다.
 * 녹음을 멈추면 1바이트 덩어리 하나를 내보내고 끝낸다(실제 소리는 없다 — 미리듣기·테이크가 생기는지만 본다).
 * deny면 마이크 권한을 거절한다.
 */
export async function installFakeRecorder(page: Page, { deny = false } = {}) {
  await page.addInitScript((deny) => {
    class FakeRecorder {
      state: 'inactive' | 'recording' = 'inactive'
      ondataavailable: ((e: { data: Blob }) => void) | null = null
      onstop: (() => void) | null = null
      start() {
        this.state = 'recording'
      }
      stop() {
        if (this.state !== 'recording') return
        this.state = 'inactive'
        this.ondataavailable?.({ data: new Blob(['x'], { type: 'audio/webm' }) })
        this.onstop?.()
      }
    }
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: FakeRecorder })
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => {
          if (deny) throw new DOMException('Permission denied', 'NotAllowedError')
          return { getTracks: () => [{ stop() {} }] }
        },
      },
    })
  }, deny)
}
