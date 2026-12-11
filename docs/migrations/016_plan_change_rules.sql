-- =====================================================
-- BandSpace Plan Change Rules Migration
-- Version: 016 (007·009·015 이후 실행. 011과는 순서 무관 — 이 파일이 자기 함수의 search_path·권한을 직접 고정한다)
-- Description: 요금제 변경 규칙 — 업그레이드 크레딧, 같은 요금제 연장, 하위 요금제 예약 (P2-43 ⑧, 사용자 결정 2026-12-11)
--
-- 운영 실행은 사람 승인 후에만 한다 (README "016", DEPLOY-CUTOVER "9"). 한 트랜잭션, 재실행 안전.
--
-- 규칙 (결제 한 번 = 30일 이용권, 자동결제 없음. cur = 그 사용자의 지금 활성 구독, 많아야 하나 — 015):
--   new        cur 없음            → 지금부터 30일. 금액 = 가격표.
--   upgrade    요청 요금제 > cur   → 지금부터 새 30일, cur는 끝난다(대체). 금액 = 가격(새) − 가격(cur) × 남은 시간 / 30일, 10원 올림.
--   extend     요청 요금제 = cur   → cur가 끝나는 시각부터 30일(예약). 금액 = 가격표. cur는 그때까지 그대로.
--   downgrade  요청 요금제 < cur   → cur가 끝나는 시각부터 30일(예약). 금액 = 하위 요금제 가격표. cur는 그때까지 그대로.
--   예약(아직 시작하지 않은 이용권)은 사용자당 하나. 시작 전에 취소하면 전액 환불(서버가 토스 취소 뒤 cancel_subscription).
--   금액 계산은 서버가 주문을 만들 때 한다(server/src/services/planChange.ts). DB는 "주문을 만들 때 본 상태가 지금도 그대로인지"를 지킨다.
--
-- 바꾸는 것:
--   1) subscriptions.status에 'scheduled' 추가 (CHECK 교체). 예약 행: status='scheduled', start_date = cur.end_date, end_date = +30일.
--   2) 부분 유니크 인덱스 uq_subscriptions_one_scheduled_per_user (user_id) WHERE status = 'scheduled' — 예약은 하나.
--      (활성은 하나 — 015의 uq_subscriptions_one_active_per_user 그대로)
--   3) payment_orders에 주문을 만들 때의 판단을 남긴다(전부 NULL 허용·기본값 — 예전 서버의 INSERT는 그대로 된다):
--        change_kind ('new'|'upgrade'|'extend'|'downgrade', NULL = 016 전 방식의 주문),
--        base_subscription_id (주문 때의 cur. new면 NULL), credit_amount (업그레이드 크레딧, 그 밖은 0)
--   4) promote_scheduled_subscription(p_user_id) (신규, 내부용): 기간이 지난 활성 구독을 expired로 바꾸고,
--      활성 구독이 없으면 예약을 활성으로 올린다. cur가 제 기한에 끝났으면 예약의 기간은 그대로(start_date = cur.end_date — 빈틈 없음).
--      cur가 일찍 끝났으면(환불 취소 등) 예약을 지금으로 당긴다(start_date = NOW(), 길이는 그대로).
--      아주 늦게 올려 이미 기간이 지났으면 expired로 둔다. 호출자가 사용자 잠금을 잡고 부른다.
--   5) subscription_state(p_user_id) (신규): 잠금 → 4) → 그 사용자의 활성·예약 행(0~2행). 서버의 모든 요금제 읽기가 이 함수다
--      = "읽을 때 올린다". 그래서 서버가 답하는 활성 요금제는 언제나 "지금을 덮는 기간의 구독"이다.
--   6) record_confirmed_payment (시그니처 그대로, 본문 교체): 주문(payment_orders)의 change_kind를 읽어 위 규칙대로 기록한다.
--        - 주문의 사용자·요금제·금액이 인자와 다르면 23505(아무것도 남기지 않음).
--        - 지금의 cur가 주문의 base_subscription_id와 다르면 SQLSTATE BS017(요금제 상태가 바뀜) — 크레딧 이중 사용·
--          같은 상태에서 만든 주문 두 개의 이중 결제를 막는다. 서버는 그 결제를 자동 취소(환불)한다.
--        - extend/downgrade인데 예약이 이미 있으면 SQLSTATE BS016.
--        - new/upgrade: 015와 같이 앞 활성 구독을 끝내고 지금 시작. 예약이 있으면 새 기간 뒤로 옮긴다(길이 그대로).
--        - change_kind가 NULL(016 전 방식의 주문·예전 서버·주문 행 없음): 015와 같은 동작(대체) + 예약을 새 기간 뒤로 옮김.
--   7) cancel_active_subscriptions (시그니처 그대로): 4)를 먼저 하고, 예약이 있으면 SQLSTATE BS016으로 거절한다
--      (무료로 내리기는 예약을 먼저 취소해야 한다 — 돈이 걸린 예약을 조용히 버리지 않는다).
--   8) cancel_subscription (시그니처 그대로): 'scheduled' 행도 취소한다(예약 취소·환불). 사용자 잠금을 잡고, 끝에 4)를 한다
--      (활성 구독을 환불 취소했는데 예약이 있으면 예약이 지금 시작한다).
--   9) 환불 취소와 요금제 변경이 겹치지 않게 (PR #291 리뷰 H1): subscriptions.cancel_requested_at (NULL 허용) +
--      mark_subscription_cancel(p_subscription_id, p_cancelling) (신규). 서버는 토스 환불을 부르기 **전에** 이 함수로
--      그 구독에 "환불 진행 중" 표시를 남기고(사용자 잠금 안, active·scheduled일 때만 TRUE), 6)은 지금의 활성 구독에
--      표시가 있으면 BS017로 거절한다 → 환불과 겹친 업그레이드는 기록되지 않고 자동 환불된다(크레딧과 환불을 둘 다 받지 못한다).
--      토스가 환불을 거절하면 표시를 지운다(p_cancelling = FALSE). 표시는 저절로 풀리지 않는다: 표시 뒤 서버가 죽으면
--      구독은 그대로 활성이고(환불이 됐든 안 됐든 잃는 것 없음) 요금제 변경만 막힌다 — 결제 취소를 다시 요청하면
--      토스 취소가 멱등이라 마저 끝난다. 8)은 표시가 있는 구독이 그 사이 다른 경로로 끝났어도(무료로 내리기·만료)
--      결제 행을 취소로 맞추고 TRUE를 돌려준다(환불은 이미 나갔다).
--
-- 동시성: 여섯 함수 모두 015와 같은 사용자별 advisory lock (715, hashtext(user_id))을 맨 앞에서 잡는다 →
--   같은 사용자의 읽기(올리기)·기록·해지·취소가 한 줄로 선다. 뒤에 온 기록은 앞 기록이 커밋한 상태를 보고 판단한다:
--   업그레이드 둘이 겹치면 둘째는 BS017(환불), 연장과 예약이 겹치면 둘째는 BS016(환불). 유니크 인덱스 둘은 그 위의 안전망이다.
--   잠금 순서: advisory lock(사용자) → payments 행(주문) → subscriptions 행.
--
-- 서버와의 순서: 무관. server/test/migration-016.test.ts가 세 조합을 실제 Postgres(PGlite)에서 실행한다.
--   - 새 서버 + 016 전 DB: subscription_state가 없으면(PGRST202) 예전 방식으로 동작한다 — 같은 요금제 주문은 409,
--     다른 유료 요금제는 가격표 금액으로 바로 대체(015 동작), 예약 없음. 화면은 서버가 답한 그대로("지금 변경") 보인다.
--   - 예전 서버 + 016 뒤 DB: 함수 시그니처가 같고, 예전 서버의 주문은 change_kind가 NULL이라 015와 같은 동작이다.
--     예약 행은 예전 서버가 만들지 않는다(새 서버가 만든 예약이 있는 채로 서버만 되돌리면: 예약은 그대로 남고,
--     예전 서버는 그것을 보이지도 올리지도 않으며 무료로 내리기는 500으로 거절된다 → 서버를 다시 올리거나 "되돌리기" 1번).
--   - 새 서버가 도는 중에 적용: 적용 전에 만든 주문(change_kind 없음)은 예전 방식으로 기록되고, 그 뒤 주문부터 새 규칙이다.
--
-- 실행 전 확인 (기대값과 다르면 멈추고 원인부터 본다):
--   -- ⓐ 015가 적용돼 있다 → true
--   SELECT to_regclass('public.uq_subscriptions_one_active_per_user') IS NOT NULL AS m015;
--   -- ⓑ status CHECK가 하나이고 'scheduled'가 없다(이미 있으면 016 재실행 — 그래도 안전하다)
--   SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
--    WHERE conrelid = 'public.subscriptions'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%status%';
--   -- ⓒ 진행 중인 결제(pending)가 없다 → 0 (있으면 끝나기를 기다린다 — 실행 순간에 겹친 승인은 새 본문으로 기록된다)
--   SELECT count(*) FROM public.payments WHERE status = 'pending';
--   -- ⓓ 만료 전 미결 주문이 없다 → 0 (PR #291 리뷰 L5). 016 전에 발급된 주문은 change_kind가 없어 승인 전 상태 검사를
--   --    건너뛴다 — 남아 있으면 적용 뒤 새 규칙으로 업그레이드한 사용자가 그 주문까지 결제해 한 번 더 대체될 수 있다.
--   --    0이 아니면 주문 만료(발급 30분)까지 기다렸다가 다시 확인한다.
--   SELECT count(*) FROM public.payment_orders WHERE expires_at > now() AND confirm_attempted_at IS NULL;
--
-- 백업: 필요 없다 — 이 파일은 기존 행의 값을 바꾸지 않는다(제약·인덱스·컬럼·함수만 추가·교체).
--   함수 본문은 015·007 파일에 그대로 있어 되돌릴 수 있다.
--
-- 확인 쿼리 (실행 후):
--   -- ① status에 scheduled 허용 → 1행, 정의에 'scheduled'
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint
--    WHERE conrelid = 'public.subscriptions'::regclass AND conname = 'subscriptions_status_check';
--   -- ② 인덱스 2행 (활성 하나 — 015, 예약 하나 — 016)
--   SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
--      AND indexname IN ('uq_subscriptions_one_active_per_user', 'uq_subscriptions_one_scheduled_per_user');
--   -- ③ 주문 컬럼 3개
--   SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'payment_orders'
--      AND column_name IN ('change_kind', 'base_subscription_id', 'credit_amount');
--   -- ④ 함수 6개: search_path 고정, anon·authenticated 실행 불가, service_role 실행 가능
--   SELECT p.oid::regprocedure AS fn, p.proconfig,
--          has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
--          has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
--     FROM pg_proc p
--    WHERE p.pronamespace = 'public'::regnamespace
--      AND p.proname IN ('record_confirmed_payment', 'cancel_active_subscriptions', 'cancel_subscription',
--                        'subscription_state', 'promote_scheduled_subscription', 'mark_subscription_cancel');
--   -- 기대: 6행, proconfig = {search_path=public, pg_temp}, anon = false, authenticated = false, service_role = true
--   -- ⑤ 새 본문이 들어갔는지 → true
--   SELECT pg_get_functiondef('public.record_confirmed_payment(uuid, text, text, text, integer, integer)'::regprocedure)
--          LIKE '%change_kind%' AS m016_function;
--   -- ⑥ 활성 둘·예약 둘인 사용자 → 0
--   SELECT count(*) FROM (SELECT user_id, status FROM public.subscriptions WHERE status IN ('active', 'scheduled')
--                          GROUP BY user_id, status HAVING count(*) > 1) d;
--   -- ⑦ 환불 진행 표시 컬럼 → 1행
--   SELECT column_name FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'subscriptions' AND column_name = 'cancel_requested_at';
--
-- 되돌리기 (순서 중요):
--   1) 예약 행이 없어야 한다 → 0. 있으면 먼저 처리한다(사용자에게 환불: 토스에서 그 payment_key 취소 뒤
--      SELECT public.cancel_subscription('<id>', true, '016 되돌리기');  또는 시작할 때까지 기다린다).
--      SELECT count(*) FROM public.subscriptions WHERE status = 'scheduled';
--   2) 함수 본문을 되돌린다: 015_single_active_subscription.sql 파일 전체를 다시 실행(재실행 안전 —
--      record_confirmed_payment·cancel_active_subscriptions가 015 본문으로 돌아간다)한 뒤, 007_subscriptions.sql의
--      "5. cancel_subscription" 블록(CREATE OR REPLACE FUNCTION … $$;)을 다시 실행하고
--      ALTER FUNCTION public.cancel_subscription(uuid, boolean, text) SET search_path = public, pg_temp;
--   3) DROP FUNCTION IF EXISTS public.subscription_state(uuid);
--      DROP FUNCTION IF EXISTS public.promote_scheduled_subscription(uuid);
--      DROP FUNCTION IF EXISTS public.mark_subscription_cancel(uuid, boolean);
--      (cancel_requested_at 컬럼은 남겨도 된다 — NULL 허용이라 어느 서버도 영향이 없다. 지우려면
--       ALTER TABLE public.subscriptions DROP COLUMN IF EXISTS cancel_requested_at; — subscription_state를 지운 뒤에.)
--      (새 서버는 subscription_state가 없으면 예전 방식으로 동작한다.)
--   4) DROP INDEX IF EXISTS public.uq_subscriptions_one_scheduled_per_user;
--      ALTER TABLE public.subscriptions DROP CONSTRAINT IF EXISTS subscriptions_status_check;
--      ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_status_check
--        CHECK (status IN ('active', 'cancelled', 'expired'));
--   5) (선택) 주문 컬럼은 남겨도 된다(NULL 허용·기본값이라 어느 서버도 영향이 없다). 지우려면:
--      ALTER TABLE public.payment_orders DROP COLUMN IF EXISTS change_kind,
--        DROP COLUMN IF EXISTS base_subscription_id, DROP COLUMN IF EXISTS credit_amount;
--   6) NOTIFY pgrst, 'reload schema';
-- =====================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 제약·인덱스·함수 교체 사이에 다른 쓰기가 끼지 않게 한다 (읽기는 막지 않는다)
LOCK TABLE public.subscriptions IN SHARE ROW EXCLUSIVE MODE;

-- -----------------------------------------------------
-- 1. subscriptions.status에 'scheduled' 추가
--    007의 CHECK는 이름 없이 만들어졌다(보통 subscriptions_status_check) — 이름에 기대지 않고 정의로 찾아 바꾼다.
-- -----------------------------------------------------
DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'public.subscriptions'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%status%' AND pg_get_constraintdef(oid) LIKE '%expired%'
  LOOP
    EXECUTE format('ALTER TABLE public.subscriptions DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_status_check
  CHECK (status IN ('active', 'cancelled', 'expired', 'scheduled'));

-- -----------------------------------------------------
-- 2. 사용자당 예약 하나 (부분 유니크 인덱스)
-- -----------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscriptions_one_scheduled_per_user
  ON public.subscriptions (user_id) WHERE status = 'scheduled';

COMMENT ON INDEX public.uq_subscriptions_one_scheduled_per_user IS
  '사용자당 예약(아직 시작하지 않은 이용권)은 하나 (016)';

-- 환불 진행 표시 (리뷰 H1): 토스 환불을 부르기 전에 남긴다. 표시가 있는 구독 위에서는 요금제 변경을 기록하지 않는다
ALTER TABLE public.subscriptions ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ;
COMMENT ON COLUMN public.subscriptions.cancel_requested_at IS
  '환불(결제 취소) 진행 표시 (016). 서버가 토스 환불 전에 남기고, 토스가 거절하면 지운다';

-- -----------------------------------------------------
-- 3. payment_orders: 주문을 만들 때의 판단
-- -----------------------------------------------------
ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS change_kind TEXT,
  ADD COLUMN IF NOT EXISTS base_subscription_id UUID,
  ADD COLUMN IF NOT EXISTS credit_amount INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.payment_orders DROP CONSTRAINT IF EXISTS payment_orders_change_kind_check;
ALTER TABLE public.payment_orders ADD CONSTRAINT payment_orders_change_kind_check
  CHECK (change_kind IS NULL OR change_kind IN ('new', 'upgrade', 'extend', 'downgrade'));

-- new ⇔ 기준 구독 없음. 016 전 방식의 주문(change_kind NULL)은 기준 구독을 적지 않는다
ALTER TABLE public.payment_orders DROP CONSTRAINT IF EXISTS payment_orders_change_base_check;
ALTER TABLE public.payment_orders ADD CONSTRAINT payment_orders_change_base_check
  CHECK (CASE WHEN change_kind IS NULL OR change_kind = 'new' THEN base_subscription_id IS NULL
              ELSE base_subscription_id IS NOT NULL END);

-- 크레딧은 업그레이드에만
ALTER TABLE public.payment_orders DROP CONSTRAINT IF EXISTS payment_orders_credit_check;
ALTER TABLE public.payment_orders ADD CONSTRAINT payment_orders_credit_check
  CHECK (credit_amount >= 0 AND (credit_amount = 0 OR change_kind = 'upgrade'));

COMMENT ON COLUMN public.payment_orders.change_kind IS '주문 때 정한 변경 종류 (016). NULL = 016 전 방식(바로 대체)';
COMMENT ON COLUMN public.payment_orders.base_subscription_id IS '주문 때의 활성 구독 (016). 기록할 때 지금의 활성 구독과 같아야 한다';
COMMENT ON COLUMN public.payment_orders.credit_amount IS '업그레이드 크레딧(원) = 가격표 − amount (016)';

-- -----------------------------------------------------
-- 4. promote_scheduled_subscription: 기간이 지난 활성 구독 정리 + 예약을 활성으로 (내부용 — 호출자가 사용자 잠금을 잡는다)
-- -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.promote_scheduled_subscription(p_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.subscriptions s
     SET status = 'expired', updated_at = NOW()
   WHERE s.user_id = p_user_id AND s.status = 'active' AND s.end_date <= NOW();

  IF NOT EXISTS (SELECT 1 FROM public.subscriptions s WHERE s.user_id = p_user_id AND s.status = 'active') THEN
    -- SET의 오른쪽은 모두 바꾸기 전 값이다. 시작이 아직 안 왔으면(앞 구독이 일찍 끝남) 지금으로 당긴다
    UPDATE public.subscriptions s
       SET start_date = LEAST(s.start_date, NOW()),
           end_date = LEAST(s.start_date, NOW()) + (s.end_date - s.start_date),
           status = CASE WHEN LEAST(s.start_date, NOW()) + (s.end_date - s.start_date) > NOW() THEN 'active' ELSE 'expired' END,
           updated_at = NOW()
     WHERE s.user_id = p_user_id AND s.status = 'scheduled';
  END IF;
END;
$$;

-- -----------------------------------------------------
-- 5. subscription_state: 지금의 활성·예약 행 (읽으면서 올린다). 활성이 먼저
-- -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.subscription_state(p_user_id UUID)
RETURNS SETOF public.subscriptions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required' USING ERRCODE = 'null_value_not_allowed';
  END IF;

  PERFORM pg_advisory_xact_lock(715, hashtext(p_user_id::text));
  PERFORM public.promote_scheduled_subscription(p_user_id);

  RETURN QUERY
    SELECT s.* FROM public.subscriptions s
     WHERE s.user_id = p_user_id AND s.status IN ('active', 'scheduled')
     ORDER BY (s.status = 'active') DESC;
END;
$$;

-- -----------------------------------------------------
-- 6. record_confirmed_payment: 주문의 change_kind대로 기록
--    015와 같은 점: 시그니처, 멱등(같은 조합의 confirmed → 기존 구독 그대로 반환, 아무것도 바꾸지 않음),
--    pending 전환, 실패하면 아무것도 남기지 않는다(대체·예약 옮김도 함께 롤백).
-- -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_confirmed_payment(
  p_user_id UUID,
  p_order_id TEXT,
  p_payment_key TEXT,
  p_plan_type TEXT,
  p_amount INTEGER,
  p_period_days INTEGER
)
RETURNS public.subscriptions
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_existing public.payments;
  v_order public.payment_orders;
  v_cur public.subscriptions;
  v_sub public.subscriptions;
BEGIN
  -- 같은 사용자의 구독 읽기·기록·해지를 직렬화한다 (715 = 015와 같은 잠금 분류 번호, 트랜잭션이 끝나면 풀린다)
  PERFORM pg_advisory_xact_lock(715, hashtext(p_user_id::text));

  -- 같은 주문을 동시에 기록하려는 요청(요청 처리 vs 재조정 작업)은 이 행 잠금으로 직렬화된다
  SELECT * INTO v_existing
    FROM public.payments
   WHERE order_id = p_order_id
   FOR UPDATE;

  IF FOUND THEN
    IF v_existing.user_id <> p_user_id
       OR v_existing.payment_key <> p_payment_key
       OR v_existing.plan_type <> p_plan_type
       OR v_existing.amount <> p_amount THEN
      RAISE EXCEPTION 'payment conflict (order_id=%)', p_order_id USING ERRCODE = 'unique_violation';
    END IF;

    IF v_existing.status = 'confirmed' THEN
      SELECT * INTO v_sub FROM public.subscriptions WHERE id = v_existing.subscription_id;
      IF FOUND THEN
        RETURN v_sub;
      END IF;
    END IF;

    IF v_existing.status <> 'pending' THEN
      RAISE EXCEPTION 'payment already % (order_id=%)', v_existing.status, p_order_id USING ERRCODE = 'unique_violation';
    END IF;
  END IF;

  -- 지금의 활성 구독 (기간이 지난 것은 정리하고, 올릴 예약이 있으면 올린 뒤)
  PERFORM public.promote_scheduled_subscription(p_user_id);
  SELECT * INTO v_cur FROM public.subscriptions WHERE user_id = p_user_id AND status = 'active';

  -- 주문 때의 판단. 행이 없거나 change_kind가 NULL이면 016 전 방식(바로 대체)
  SELECT * INTO v_order FROM public.payment_orders WHERE order_id = p_order_id;

  IF v_order.change_kind IS NOT NULL THEN
    IF v_order.user_id <> p_user_id OR v_order.plan_type <> p_plan_type OR v_order.amount <> p_amount THEN
      RAISE EXCEPTION 'payment does not match its order (order_id=%)', p_order_id USING ERRCODE = 'unique_violation';
    END IF;
    -- 주문을 만들 때 본 활성 구독이 지금도 그대로여야 한다 (크레딧 이중 사용·같은 상태의 주문 두 개 방지)
    IF v_cur.id IS DISTINCT FROM v_order.base_subscription_id THEN
      RAISE EXCEPTION 'plan_state_changed: active subscription differs from the one the order was priced against (order_id=%)', p_order_id
        USING ERRCODE = 'BS017';
    END IF;
    -- 그 구독이 환불되는 중이면 그 위에 쌓지 않는다 (크레딧을 쓰고 환불도 받는 것을 막는다 — 리뷰 H1)
    IF v_cur.id IS NOT NULL AND v_cur.cancel_requested_at IS NOT NULL THEN
      RAISE EXCEPTION 'plan_state_changed: the active subscription is being refunded (order_id=%)', p_order_id
        USING ERRCODE = 'BS017';
    END IF;
  END IF;

  IF v_order.change_kind IN ('extend', 'downgrade') THEN
    -- 예약: 지금 구독이 끝나는 시각부터. 예약은 하나
    IF EXISTS (SELECT 1 FROM public.subscriptions WHERE user_id = p_user_id AND status = 'scheduled') THEN
      RAISE EXCEPTION 'scheduled_exists: user already has a scheduled subscription (order_id=%)', p_order_id
        USING ERRCODE = 'BS016';
    END IF;

    INSERT INTO public.subscriptions (user_id, plan_type, status, amount, payment_key, start_date, end_date)
    VALUES (p_user_id, p_plan_type, 'scheduled', p_amount, p_payment_key,
            v_cur.end_date, v_cur.end_date + make_interval(days => p_period_days))
    RETURNING * INTO v_sub;
  ELSE
    -- new / upgrade / 016 전 방식: 지금 시작. 앞 활성 구독은 끝난다(대체 — 015와 같은 표시: cancelled_at = 새 구독의 start_date)
    UPDATE public.subscriptions
       SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
     WHERE user_id = p_user_id AND status = 'active';

    INSERT INTO public.subscriptions (user_id, plan_type, status, amount, payment_key, start_date, end_date)
    VALUES (p_user_id, p_plan_type, 'active', p_amount, p_payment_key, NOW(), NOW() + make_interval(days => p_period_days))
    RETURNING * INTO v_sub;

    -- 예약된 이용권은 새 기간이 끝난 뒤로 옮긴다 (길이 그대로)
    UPDATE public.subscriptions s
       SET start_date = v_sub.end_date,
           end_date = v_sub.end_date + (s.end_date - s.start_date),
           updated_at = NOW()
     WHERE s.user_id = p_user_id AND s.status = 'scheduled';
  END IF;

  IF v_existing.id IS NOT NULL THEN
    UPDATE public.payments
       SET status = 'confirmed', subscription_id = v_sub.id, updated_at = NOW()
     WHERE id = v_existing.id;
  ELSE
    -- payment_key가 다른 주문에 이미 쓰였으면 여기서 유니크 위반 → 전체 롤백
    INSERT INTO public.payments (user_id, order_id, payment_key, plan_type, amount, status, subscription_id)
    VALUES (p_user_id, p_order_id, p_payment_key, p_plan_type, p_amount, 'confirmed', v_sub.id);
  END IF;

  RETURN v_sub;
END;
$$;

-- -----------------------------------------------------
-- 7. cancel_active_subscriptions: 무료로 내리기 (결제는 취소 표시하지 않는다 — 015와 같다)
--    예약이 있으면 거절한다(BS016). 반환값의 뜻은 015와 같다.
-- -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_active_subscriptions(p_user_id UUID)
RETURNS TABLE (cancelled_count INTEGER, remaining_active INTEGER)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cancelled INTEGER;
  v_remaining INTEGER;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required' USING ERRCODE = 'null_value_not_allowed';
  END IF;

  PERFORM pg_advisory_xact_lock(715, hashtext(p_user_id::text));
  PERFORM public.promote_scheduled_subscription(p_user_id);

  IF EXISTS (SELECT 1 FROM public.subscriptions s WHERE s.user_id = p_user_id AND s.status = 'scheduled') THEN
    RAISE EXCEPTION 'scheduled_exists: cancel the scheduled subscription first (user_id=%)', p_user_id
      USING ERRCODE = 'BS016';
  END IF;

  UPDATE public.subscriptions s
     SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
   WHERE s.user_id = p_user_id AND s.status = 'active';
  GET DIAGNOSTICS v_cancelled = ROW_COUNT;

  SELECT count(*)::int INTO v_remaining
    FROM public.subscriptions s
   WHERE s.user_id = p_user_id AND s.status = 'active' AND s.end_date > NOW();

  RETURN QUERY SELECT v_cancelled, v_remaining;
END;
$$;

-- -----------------------------------------------------
-- 8. cancel_subscription: 활성 또는 예약 구독 취소 (+ 결제 취소 표시)를 한 트랜잭션으로
--    active·scheduled가 아니면 false (007과 같다). 활성 구독을 취소했는데 예약이 있으면 예약이 지금 시작한다.
-- -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.cancel_subscription(
  p_subscription_id UUID,
  p_cancel_payment BOOLEAN,
  p_reason TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user UUID;
  v_refunding BOOLEAN;
BEGIN
  SELECT user_id INTO v_user FROM public.subscriptions WHERE id = p_subscription_id;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  PERFORM pg_advisory_xact_lock(715, hashtext(v_user::text));

  UPDATE public.subscriptions
     SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
   WHERE id = p_subscription_id AND status IN ('active', 'scheduled');

  IF NOT FOUND THEN
    -- 환불 진행 표시가 있는 구독이 그 사이 다른 경로로 끝났다(무료로 내리기·만료·예전 방식의 대체):
    -- 환불은 이미 나갔으니 결제 행만 취소로 맞춘다. 표시가 없으면 007과 같이 FALSE
    SELECT cancel_requested_at IS NOT NULL INTO v_refunding FROM public.subscriptions WHERE id = p_subscription_id;
    IF p_cancel_payment AND v_refunding THEN
      UPDATE public.payments
         SET status = 'cancelled', cancel_reason = p_reason, cancelled_at = NOW(), updated_at = NOW()
       WHERE subscription_id = p_subscription_id AND status = 'confirmed';
      RETURN TRUE;
    END IF;
    RETURN FALSE;
  END IF;

  IF p_cancel_payment THEN
    UPDATE public.payments
       SET status = 'cancelled', cancel_reason = p_reason, cancelled_at = NOW(), updated_at = NOW()
     WHERE subscription_id = p_subscription_id AND status = 'confirmed';
  END IF;

  PERFORM public.promote_scheduled_subscription(v_user);

  RETURN TRUE;
END;
$$;

-- -----------------------------------------------------
-- 9. mark_subscription_cancel: 환불 진행 표시를 남기거나(p_cancelling = TRUE) 지운다(FALSE) — 사용자 잠금 안에서
--    TRUE: 그 구독이 아직 active·scheduled일 때만 표시하고 TRUE. 이미 끝났으면(겹친 업그레이드가 먼저 기록됨 등) FALSE
--          → 서버는 환불하지 않는다. 이미 표시돼 있어도 TRUE(다시 시도 — 토스 취소는 멱등이다).
--    FALSE: 표시를 지운다(토스가 환불을 거절했을 때). 지웠으면 TRUE.
-- -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_subscription_cancel(p_subscription_id UUID, p_cancelling BOOLEAN)
RETURNS BOOLEAN
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user UUID;
BEGIN
  SELECT user_id INTO v_user FROM public.subscriptions WHERE id = p_subscription_id;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  PERFORM pg_advisory_xact_lock(715, hashtext(v_user::text));

  IF p_cancelling THEN
    PERFORM public.promote_scheduled_subscription(v_user);
    UPDATE public.subscriptions
       SET cancel_requested_at = COALESCE(cancel_requested_at, NOW()), updated_at = NOW()
     WHERE id = p_subscription_id AND status IN ('active', 'scheduled');
  ELSE
    UPDATE public.subscriptions
       SET cancel_requested_at = NULL, updated_at = NOW()
     WHERE id = p_subscription_id AND cancel_requested_at IS NOT NULL;
  END IF;

  RETURN FOUND;
END;
$$;

-- 함수는 서버(service_role)만 실행 (Supabase 기본 권한이 새 함수에 anon/authenticated EXECUTE를 붙인다 → 명시적으로 회수)
REVOKE ALL ON FUNCTION public.promote_scheduled_subscription(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.subscription_state(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_confirmed_payment(UUID, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_active_subscriptions(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_subscription(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_subscription_cancel(UUID, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_scheduled_subscription(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.subscription_state(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_confirmed_payment(UUID, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_active_subscriptions(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_subscription(UUID, BOOLEAN, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_subscription_cancel(UUID, BOOLEAN) TO service_role;

COMMIT;

-- PostgREST 스키마 캐시 갱신 (새 함수·컬럼을 바로 인식. 갱신 전에는 서버가 예전 방식으로 동작한다)
NOTIFY pgrst, 'reload schema';

DO $$
BEGIN
  RAISE NOTICE '016_plan_change_rules.sql 마이그레이션 완료!';
END $$;
