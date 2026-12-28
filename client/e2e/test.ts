/**
 * 모든 E2E가 쓰는 test. 자동 fixture:
 *   mock          가짜 백엔드 설치(테스트마다 새 DB). 끝날 때 차단·미처리 요청이 0이어야 한다
 *   consoleErrors 페이지 console.error·처리 안 된 예외 수집. 끝날 때 0이어야 한다
 *                 (의도한 실패 응답은 consoleErrors.allow(/패턴/)로 그 테스트에서만 허용)
 */
import { test as base, expect as strictExpect, type ConsoleMessage } from '@playwright/test'
import { installMocks, type MockBackend } from './mocks'

export interface ConsoleErrors {
  /** 이 테스트에서 허용할 오류 (메시지 + 위치 URL에 대해 검사) */
  allow(pattern: RegExp): void
  readonly errors: string[]
}

/**
 * expect — 기준 이미지 비교(`toHaveScreenshot`)만 "무른" 단정으로 돌린다: 다르면 그 시험은 똑같이 실패하지만 멈추지 않고 끝까지 가서,
 * 한 시험 안의 다른 이미지들도 한 번의 실행에서 모두 비교되고 `-actual`이 남는다(화면 모양을 바꾼 PR이 CI를 여러 번 돌리지 않고
 * linux 기준 이미지를 한 번에 모으게). 허용 오차·기준은 그대로다. 나머지 단정은 전처럼 그 자리에서 멈춘다
 */
export const expect: typeof strictExpect = new Proxy(strictExpect, {
  apply(target, _this, args: Parameters<typeof strictExpect>) {
    const strict = target(...args) as object
    return new Proxy(strict, {
      get(matchers, name, receiver) {
        if (name !== 'toHaveScreenshot') return Reflect.get(matchers, name, receiver) as unknown
        const soft = target.soft(...args) as unknown as { toHaveScreenshot: (...a: unknown[]) => Promise<void> }
        return (...a: unknown[]) => soft.toHaveScreenshot(...a)
      },
    })
  },
})

export const test = base.extend<{ mock: MockBackend; consoleErrors: ConsoleErrors }>({
  mock: [
    async ({ context }, use, testInfo) => {
      const mock = await installMocks(context)
      await use(mock)
      // 실패하면 시그널링 시간순 기록을 첨부한다(P2-18f: 비동기 순서가 얽힌 flaky 진단)
      if (testInfo.status !== testInfo.expectedStatus) {
        const timeline = mock.signaling.timeline()
        if (timeline) await testInfo.attach('signaling-timeline.txt', { body: timeline, contentType: 'text/plain' })
      }
      expect(mock.violations, 'mock이 처리하지 못했거나 차단한 요청').toEqual([])
    },
    { auto: true },
  ],

  consoleErrors: [
    async ({ page }, use) => {
      const allowed: RegExp[] = []
      const errors: string[] = []
      const record = (text: string) => {
        if (!allowed.some(re => re.test(text))) errors.push(text)
      }
      page.on('console', (msg: ConsoleMessage) => {
        if (msg.type() !== 'error') return
        const where = msg.location().url
        record(where ? `${msg.text()} @ ${where}` : msg.text())
      })
      page.on('pageerror', err => record(`pageerror: ${err.message}`))
      await use({ allow: re => allowed.push(re), errors })
      expect(errors, '브라우저 콘솔 에러').toEqual([])
    },
    { auto: true },
  ],
})
