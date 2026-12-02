// @vitest-environment jsdom
// 결제 실패 화면: 토스 failUrl의 코드·문구·주문번호를 보이고, 정보가 없으면 안내만 — 역할·이름으로 찾는다
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { PaymentFail } from './PaymentFail'

const show = (search: string) =>
  render(
    <MemoryRouter initialEntries={[`/payment/fail${search}`]}>
      <PaymentFail />
    </MemoryRouter>,
  )
const link = (name: string) => screen.getByRole('link', { name })
let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('PaymentFail', () => {
  it('정보 없이 열면 안내와 요금제 보기(/pricing)·홈으로 가기(/), 기록하지 않는다', () => {
    show('')
    expect(screen.getByRole('heading', { level: 1, name: '표시할 결제 실패 정보가 없습니다' })).toBeTruthy()
    expect(link('요금제 보기').getAttribute('href')).toBe('/pricing')
    expect(link('홈으로 가기').getAttribute('href')).toBe('/')
    expect(warn).not.toHaveBeenCalled()
  })

  it.each([
    ['PAY_PROCESS_CANCELED', '사용자가 결제를 취소했습니다.'],
    ['PAY_PROCESS_ABORTED', '결제 진행 중 오류가 발생했습니다.'],
    ['REJECT_CARD_COMPANY', '카드사에서 결제를 거절했습니다.'],
    ['INVALID_CARD_COMPANY', '유효하지 않은 카드입니다.'],
    ['NOT_SUPPORTED_INSTALLMENT', '지원하지 않는 할부 개월수입니다.'],
    ['EXCEED_MAX_DAILY_PAYMENT_COUNT', '일일 결제 한도를 초과했습니다.'],
    ['NOT_AVAILABLE_BANK', '은행 서비스 시간이 아닙니다.'],
    ['EXCEED_MAX_ONE_DAY_WITHDRAW_AMOUNT', '일일 출금 한도를 초과했습니다.'],
  ])('코드 %s → "%s"', (code, text) => {
    show(`?code=${code}&message=ignored`)
    expect(screen.getByRole('heading', { level: 1, name: '결제에 실패했습니다' })).toBeTruthy()
    expect(screen.getByText(text)).toBeTruthy()
  })

  it('모르는 코드면 토스 문구, 문구도 없으면 기본 문구', () => {
    show('?code=UNKNOWN&message=' + encodeURIComponent('잔액이 부족합니다.'))
    expect(screen.getByText('잔액이 부족합니다.')).toBeTruthy()
    cleanup()
    show('?code=UNKNOWN')
    expect(screen.getByText('결제 처리 중 오류가 발생했습니다.')).toBeTruthy()
  })

  it('주문번호가 있으면 보이고, 다시 시도하기(/pricing)·홈으로 가기(/), 실패는 warn으로 기록', () => {
    show('?code=PAY_PROCESS_CANCELED&orderId=order_e2e')
    expect(screen.getByText('주문번호: order_e2e')).toBeTruthy()
    expect(link('다시 시도하기').getAttribute('href')).toBe('/pricing')
    expect(link('홈으로 가기').getAttribute('href')).toBe('/')
    expect(warn).toHaveBeenCalledWith('Payment failed:', { code: 'PAY_PROCESS_CANCELED', message: null, orderId: 'order_e2e' })
  })

  it('주문번호가 없으면 주문번호 줄이 없다', () => {
    show('?code=PAY_PROCESS_CANCELED')
    expect(screen.queryByText(/^주문번호:/)).toBeNull()
  })
})
