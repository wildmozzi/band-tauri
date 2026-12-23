/**
 * #307 5번: 조립 한 곳(src/composition.ts). 넘긴 것은 그대로 쓰고(null 포함) 빠진 것만 운영 기본값으로 만든다.
 * 주문 서비스는 같은 구독 서비스를 쓴다(예전에는 라우터와 주기 작업이 주문 서비스를 하나씩 따로 만들었다).
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createServices } from '../src/composition'
import { createRoomService } from '../src/services/roomService'
import { PaymentOrderService } from '../src/services/paymentOrderService'
import { SubscriptionService } from '../src/services/subscriptionService'

describe('composition.createServices', () => {
  it('without Supabase: every service exists, Supabase-only parts are null', () => {
    const s = createServices({ imageStorage: null, avatarStorage: null }, null)
    assert.ok(s.subscriptionService instanceof SubscriptionService)
    assert.ok(s.paymentOrderService instanceof PaymentOrderService)
    assert.ok(s.roomService && s.stemSeparation)
    assert.equal(s.postRepository, null)
    assert.equal(s.legacyImageStorage, null)
    assert.equal(s.profilePhotoMetadata, null)
  })

  it('keeps what it is given (null too) and builds only what is missing', () => {
    const roomService = createRoomService(null)
    const s = createServices({ roomService, imageStorage: null, avatarStorage: null, postRepository: null }, null)
    assert.equal(s.roomService, roomService)
    assert.equal(s.imageStorage, null)
    assert.equal(s.postRepository, null)
  })

  it('the order service uses the same subscription service (given or built)', () => {
    const built = createServices({ imageStorage: null, avatarStorage: null }, null)
    assert.equal((built.paymentOrderService as unknown as { subscriptions: unknown }).subscriptions, built.subscriptionService)
    const given = createServices({ subscriptionService: built.subscriptionService, imageStorage: null, avatarStorage: null }, null)
    assert.equal(given.subscriptionService, built.subscriptionService)
    assert.equal((given.paymentOrderService as unknown as { subscriptions: unknown }).subscriptions, built.subscriptionService)
  })

  it('supabase를 빠뜨리면(undefined) 조용히 "백엔드 없음"이 되지 않고 던진다 (#307 8·10번 리뷰)', () => {
    assert.throws(() => createServices({}, undefined as unknown as null), /supabase is required/)
  })
})
