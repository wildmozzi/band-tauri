import type { Page } from '@playwright/test'

/**
 * 다 받은 글꼴로 화면을 처음부터 다시 배치한다(포커스와 스크롤은 처음으로 돌아간다 — 조작하기 전에 부른다).
 * 글꼴이 배치 뒤에 바뀌면 chromium이 select의 글자를 1px 다른 자리에 남기기도 해서 기준 이미지가 흔들린다.
 */
export async function relayout(page: Page) {
  await page.evaluate(() => {
    document.body.style.display = 'none'
    void document.body.offsetHeight
    document.body.style.display = ''
  })
}
