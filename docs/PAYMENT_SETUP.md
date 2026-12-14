# BandSpace 결제 기능 설정 가이드

## 개요
BandSpace는 토스페이먼츠를 통한 구독 결제 시스템을 제공합니다. 이 가이드는 결제 기능을 설정하고 테스트하는 방법을 설명합니다.

## 기능 구성

### 플랜 구조
- **무료 플랜**: 기본 합주 기능 (최대 4명, 광고 표시)
- **Standard 플랜**: 월 2,900원 (최대 6명, 클라우드 저장, Mix Lab 기본)
- **Pro 플랜**: 월 6,900원 (최대 8명, 자동 믹싱, 팀 관리, 무제한 저장)

### 결제 방법
- 신용카드
- 계좌이체
- 카카오페이
- 네이버페이

## 설정 방법

### 1. 토스페이먼츠 계정 설정

1. [토스페이먼츠 개발자센터](https://developers.tosspayments.com/)에서 계정 생성
2. 테스트용 API 키 발급:
   - 클라이언트 키: `test_ck_...` (개발자센터에서 확인)
   - 시크릿 키: `test_sk_...` (개발자센터에서 확인, **절대 커밋 금지**)

### 2. 환경변수 설정

#### 클라이언트 (.env)
```bash
VITE_API_URL=http://localhost:3001
VITE_TOSS_PAYMENTS_CLIENT_KEY=test_ck_your_client_key
```

#### 서버 (.env)
```bash
PORT=8080
HTTP_PORT=3001
TOSS_PAYMENTS_SECRET_KEY=test_sk_your_secret_key
NODE_ENV=development
```

### 3. 패키지 설치

#### 서버
```bash
cd server
npm install express cors dotenv axios @types/express @types/cors
```

#### 클라이언트
```bash
cd client
npm install @tosspayments/payment-sdk
```

## 서버 실행

### 1. 서버 시작
```bash
cd server
npm run dev
```
- WebSocket 서버: `ws://localhost:8080`
- HTTP API 서버: `http://localhost:3001`

### 2. 클라이언트 시작
```bash
cd client
npm run dev
```
- 클라이언트: `http://localhost:5173`

## API 엔드포인트

### 결제 관련 API
(모두 `Authorization: Bearer <Supabase access token>` 필요, `/plans` 제외. DB 마이그레이션 007·009 필요)
- `POST /api/payment/orders` `{ planType }` - 결제 주문 발급. 서버가 orderId·금액(서버 가격표)·만료(30분)를 정하고 사용자에 묶는다. 토스 결제창은 이 orderId로만 연다. 사용자당 분당 5개·동시 미결 10개를 넘으면 429. 금액은 요금제 변경 규칙으로 서버가 계산해 주문에 잠근다(상위 = 크레딧 차감, 같은 요금제 = 연장 예약, 하위 유료 = 예약 — `docs/migrations/README.md` "016"). 답의 `order`에 `kind`(`new|upgrade|extend|downgrade|replace`)·`credit`·`startsAt`·`endsAt`가 있다. 받을 수 없는 변경은 409(`code: "SCHEDULED_EXISTS"` — 예약이 이미 있음. DB에 016이 없을 때 같은 요금제는 `"ALREADY_SUBSCRIBED"`). 결제 시도 없이 만료된 주문은 만료 24시간 뒤 서버가 지운다
- `GET /api/payment/quote` - 요금제 변경 견적: 지금 상태에서 각 유료 요금제를 고르면 일어나는 일(`quotes.standard|pro`: `kind`·`available`·`reason`·`price`·`amount`·`credit`·`startsAt`·`endsAt`), 지금 구독(`user`), 예약된 이용권(`scheduled`), 무료로 내릴 수 있는지(`freeDowngrade.available`). 화면은 이 값만 보인다(스스로 계산하지 않는다)
- `POST /api/payment/scheduled/cancel` - 예약된(아직 시작하지 않은) 이용권 취소 = 전액 환불. 예약이 없으면 404(`NO_SCHEDULED`), 이미 시작했으면 409(`ALREADY_STARTED`)
- `GET /api/payment/orders/:orderId` - 본인 주문 상태 (`created | processing | paid | failed | cancelled | expired`). 남의 주문·없는 주문은 404
- `POST /api/payment/confirm` `{ paymentKey, orderId, amount, planType }` - 결제 승인. 본인 주문이고 플랜·금액이 주문과 같을 때만 진행 (없는/남의 주문 404, 불일치 400, 만료 410). 주문을 만든 뒤 요금제 상태가 바뀌었으면 409(`PLAN_STATE_CHANGED`) — 토스 승인 전이면 결제되지 않고, 승인 뒤에 걸리면 서버가 그 결제를 자동 취소(환불)한다. 답의 `subscription.status`가 `scheduled`면 지금 기간이 끝난 뒤 시작하는 예약이다. 503이면 결과 미확정 → 클라이언트는 '결제 확인 중' 화면에서 주문 상태를 지수 백오프로 조회
- `POST /api/payment/cancel` - 결제 취소(전액 환불). 순서: 그 구독에 환불 진행 표시(DB, 016) → 토스 취소 → 구독·결제 행 취소. 표시가 있는 동안 그 구독 위의 요금제 변경은 거절된다(견적·주문 409 `CANCEL_IN_PROGRESS`, 이미 승인된 결제는 자동 환불) — 크레딧과 환불을 둘 다 받지 못한다. 그 사이 구독이 끝났으면(겹친 업그레이드 등) 환불 없이 409 `PLAN_STATE_CHANGED`. 토스가 거절하면 400(표시 해제), 결과를 모르면 503 `CANCEL_UNCERTAIN`(표시 유지 — 다시 요청하면 마저 끝난다)
- `GET /api/payment/subscription/:userId` - 구독 정보 조회
- `POST /api/payment/change-plan` - 플랜 변경(`newPlan: "free"`만 — 활성 구독을 **전부** 해지, 환불 없음. 예약된 이용권이 있으면 409 `SCHEDULED_EXISTS` — 예약을 먼저 취소). 답의 `newPlan`은 해지 뒤 다시 읽은 실제 상태다. 해지 뒤에도 유료면 409(`currentPlan`). 사용자당 활성 구독은 하나다: 새 결제가 승인되면 앞 구독은 끝난다(`docs/migrations/015_single_active_subscription.sql`)
- `GET /api/payment/plans` - 플랜 정보 조회

## 테스트 방법

### 1. 테스트 카드 정보
토스페이먼츠 테스트 환경에서 사용할 수 있는 카드 정보:

- **카드번호**: 4300-0000-0000-0000
- **유효기간**: 아무 미래 날짜
- **CVC**: 아무 3자리 숫자
- **비밀번호**: 아무 2자리 숫자

### 2. 결제 플로우 테스트

1. 회원가입/로그인
2. 요금제 페이지 접속 (`/pricing`)
3. 플랜 선택 후 "시작하기" 클릭
4. 결제 정보 입력
5. 결제 승인 확인
6. 플랜 업그레이드 확인

### 3. 기능 테스트

#### Standard 플랜 기능
- 합주실 최대 6명 참여
- 비공개 방 생성
- 클라우드 저장 (30일)
- Mix Lab 기본 기능
- 광고 제거

#### Pro 플랜 기능
- 합주실 최대 8명 참여
- 자동 믹싱 기능
- 클라우드 저장 무제한
- Mix Lab 고급 기능
- 팀 관리 기능
- 세션 히스토리

## 데이터 구조

### 구독 정보
```typescript
interface Subscription {
  id: string
  userId: string
  planType: 'free' | 'standard' | 'pro'
  status: 'active' | 'cancelled' | 'expired'
  startDate: Date
  endDate: Date
  paymentKey?: string
  amount: number
}
```

### 사용자 정보
```typescript
interface User {
  id: string
  email: string
  nickname: string
  planType: 'free' | 'standard' | 'pro'
  subscriptionId?: string
}
```

## 보안 고려사항

1. **API 키 보안**: 프로덕션에서는 환경변수로 관리
2. **결제 검증**: 서버에서 결제 금액과 플랜 정보 검증
3. **사용자 인증**: 결제 요청 시 사용자 인증 확인
4. **HTTPS 사용**: 프로덕션에서는 HTTPS 필수

## 프로덕션 배포

### 1. 토스페이먼츠 실제 키 발급
- 사업자 등록 후 실제 API 키 발급
- 테스트 키를 실제 키로 교체

### 2. 환경변수 설정
```bash
# 프로덕션 환경변수
TOSS_PAYMENTS_SECRET_KEY=live_sk_실제키
VITE_TOSS_PAYMENTS_CLIENT_KEY=live_ck_실제키
NODE_ENV=production
```

### 3. 데이터베이스 연동
현재는 메모리 저장소를 사용하지만, 프로덕션에서는 PostgreSQL, MongoDB 등 실제 데이터베이스 연동 필요

## 문제 해결

### 자주 발생하는 오류

1. **CORS 오류**: 서버에서 CORS 설정 확인
2. **결제 실패**: 테스트 카드 정보 확인
3. **API 연결 실패**: 서버 실행 상태 및 포트 확인

### 로그 확인
- 서버 콘솔에서 결제 관련 로그 확인
- 브라우저 개발자 도구에서 네트워크 요청 확인

## 추가 기능 개발

### 예정된 기능
- 자동 결제 갱신
- 결제 내역 조회
- 환불 처리
- 쿠폰/할인 시스템
- 팀 단위 결제

### 확장 가능한 결제 방법
- 페이팔
- 애플페이
- 구글페이
- 암호화폐 결제

## 지원

결제 기능 관련 문의:
- 이메일: support@bandspace.com
- 토스페이먼츠 개발자 문서: https://docs.tosspayments.com/