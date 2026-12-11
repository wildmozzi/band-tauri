-- =====================================================
-- BandSpace Single Active Subscription Migration
-- Version: 015 (007 이후 실행. 011과는 순서 무관 — 이 파일이 자기 함수의 search_path·권한을 직접 고정한다)
-- Description: 사용자당 활성 구독은 하나만 (PR #288 리뷰 H-1)
--
-- 운영 실행은 사람 승인 후에만 한다 (README "015", DEPLOY-CUTOVER "8"). 한 트랜잭션, 재실행 안전.
--
-- 문제:
--   007의 record_confirmed_payment는 새 구독을 넣을 때 그 사용자의 기존 활성 구독을 끝내지 않았다.
--   Standard → Pro로 올리면 활성 구독이 2개가 되고, 무료로 내리기(cancel_subscription)는 최신 1개만 해지해
--   화면에는 "무료"라고 답했지만 /subscription은 남은 Standard를 돌려줬다.
--
-- 바꾸는 것:
--   1) record_confirmed_payment (시그니처 그대로, 본문 교체):
--      새 구독을 넣기 직전에, 같은 트랜잭션에서 그 사용자의 다른 활성 구독을 모두 끝낸다(대체).
--   2) cancel_active_subscriptions(p_user_id) (신규): 그 사용자의 활성 구독을 전부 해지하고
--      (해지한 수, 해지 뒤에도 남은 유효 활성 구독 수)를 돌려준다. 무료로 내리기가 쓴다(환불 없음 — 기존과 같다).
--   3) 기존 중복 정리(1회, 멱등): 사용자당 활성 구독이 2개 이상이면 가장 최근 것 하나만 남기고 나머지를 끝낸다.
--   4) 부분 유니크 인덱스 uq_subscriptions_one_active_per_user (user_id) WHERE status = 'active'
--      — 이후로는 어떤 경로로도 활성 구독이 둘이 될 수 없다.
--   cancel_subscription(007)은 그대로 둔다(환불 취소 경로와 이전 서버가 쓴다).
--
-- "대체된 구독"을 어떻게 표시하나 (새 컬럼·새 상태값 없음 — 007 스키마만 쓴다):
--   - 기간이 남은 구독(end_date > NOW()):  status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
--   - 기간이 이미 지난 구독(주기 작업이 아직 expired로 못 바꾼 것): status = 'expired', updated_at = NOW()
--     (cancelled_at은 건드리지 않는다 — 서버의 만료 정리와 같은 결과)
--   - end_date·amount·payment_key는 바꾸지 않는다. 연결된 payments 행은 'confirmed' 그대로다(환불하지 않았으므로).
--   - 사용자가 직접 해지한 것과 구분: NOW()는 트랜잭션 시작 시각이라 대체된 구독의 cancelled_at은
--     대체한 새 구독의 start_date와 정확히 같다. 아래 "대체 내역 조회" 쿼리 참고.
--
-- 동시성 (같은 사용자의 결제 두 건이 동시에 승인될 때):
--   두 함수 모두 맨 앞에서 사용자별 트랜잭션 advisory lock을 잡는다 → 같은 사용자의 기록·해지가 한 줄로 선다.
--   뒤에 온 트랜잭션은 앞 트랜잭션이 커밋한 새 구독을 보고 그것을 대체한다(READ COMMITTED: 문장마다 새 스냅샷).
--   결과: 활성 1개(나중에 기록된 것). 유니크 인덱스는 그 위의 안전망이다 — 잠금을 거치지 않는 경로
--   (수동 SQL, 이 마이그레이션과 겹친 예전 함수 호출)가 둘째 활성 행을 넣으려 하면 23505로 막는다.
--   잠금 순서는 항상 advisory lock(사용자) → payments 행(주문) → subscriptions 행이다.
--
-- 인덱스가 위험한 경로 (검토 결과):
--   - 'active' 행을 만드는 코드는 record_confirmed_payment뿐이다. 서버의 나머지 쓰기는 active → cancelled/expired뿐이다.
--   - 이 파일은 실행 중 subscriptions를 잠가(SHARE ROW EXCLUSIVE) 정리와 인덱스 생성 사이에 끼어드는 쓰기를 막는다.
--     실행 순간에 예전 함수 본문으로 돌고 있던 승인이 있으면 그 승인은 잠금이 풀린 뒤 23505가 될 수 있다 →
--     서버는 그 결제를 자동 취소(환불)하고 "다시 시도" 안내를 한다(돈만 빠지는 일은 없다). 결제가 없는 시간에 실행한다.
--   - 되돌릴 때 함수만 007로 되돌리고 인덱스를 남기면 유료 → 유료 변경이 전부 23505(자동 환불)가 된다.
--     반드시 인덱스를 먼저 지운다(아래 "되돌리기").
--
-- 서버와의 순서: 무관. 새 서버는 015 전에도 동작한다(cancel_active_subscriptions가 없으면 예전 함수로 하나씩 해지).
--   예전 서버는 015 뒤에도 동작한다(시그니처가 같고 cancel_subscription이 그대로다).
--   server/test/migration-015.test.ts가 두 조합을 실제 Postgres(PGlite)에서 실행한다.
--
-- 실행 전 (권장): 정리 대상 백업 — 활성 구독이 2개 이상인 사용자의 활성 행만(남길 것·끝낼 것 모두).
-- 한 트랜잭션으로 실행한다(나눠 실행하면 CREATE와 RLS 사이에 Supabase 기본 권한으로 anon/authenticated가 읽을 수 있다):
--   BEGIN;
--   CREATE TABLE public._backup_015_subscriptions AS
--     SELECT * FROM public.subscriptions
--      WHERE status = 'active'
--        AND user_id IN (SELECT user_id FROM public.subscriptions WHERE status = 'active'
--                         GROUP BY user_id HAVING count(*) > 1);
--   ALTER TABLE public._backup_015_subscriptions ADD COLUMN repaired_at TIMESTAMPTZ;  -- 실행 직후 ⑤가 채운다
--   ALTER TABLE public._backup_015_subscriptions ENABLE ROW LEVEL SECURITY;  -- 정책 없음 = 클라이언트는 못 읽는다
--   REVOKE ALL ON public._backup_015_subscriptions FROM anon, authenticated;
--   COMMIT;
--
-- 확인 쿼리 (실행 후):
--   -- ① 활성 구독이 2개 이상인 사용자 → 0
--   SELECT count(*) FROM (SELECT user_id FROM public.subscriptions WHERE status = 'active'
--                          GROUP BY user_id HAVING count(*) > 1) d;
--   -- ② 인덱스 1행 (UNIQUE ... WHERE status = 'active')
--   SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_subscriptions_one_active_per_user';
--   -- ③ 함수 3개: search_path 고정, anon·authenticated 실행 불가, service_role 실행 가능
--   SELECT p.oid::regprocedure AS fn, p.proconfig,
--          has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
--          has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
--          has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
--     FROM pg_proc p
--    WHERE p.pronamespace = 'public'::regnamespace
--      AND p.proname IN ('record_confirmed_payment', 'cancel_active_subscriptions', 'cancel_subscription');
--   -- 기대: proconfig = {search_path=public, pg_temp} (cancel_subscription은 011 전이면 {search_path=public}),
--   --       anon = false, authenticated = false, service_role = true
--   -- ④ 새 본문이 들어갔는지 → true
--   SELECT pg_get_functiondef('public.record_confirmed_payment(uuid, text, text, text, integer, integer)'::regprocedure)
--          LIKE '%pg_advisory_xact_lock%' AS m015_function;
--   -- ⑤ (백업을 만들었으면) 이 파일 실행 **직후에** 정리가 끝낸 행에 표시를 남긴다 — 되돌리기 5번이 이 표시만 되살린다.
--   --    정리는 끝낸 행 모두에 같은 updated_at(이 파일의 트랜잭션 시작 시각)을 쓴다. 기대: 끝낸 구독 수와 같은 행 수,
--   --    repaired_at 값은 한 가지. 늦게 실행하면 그사이 사용자가 바꾼 행까지 표시될 수 있다.
--   UPDATE public._backup_015_subscriptions b SET repaired_at = s.updated_at
--     FROM public.subscriptions s WHERE s.id = b.id AND s.status <> 'active' AND b.repaired_at IS NULL;
--   SELECT repaired_at, count(*) FROM public._backup_015_subscriptions GROUP BY repaired_at;
--
-- 대체 내역 조회 (필요할 때):
--   SELECT old.id AS replaced, old.plan_type AS old_plan, new.id AS replaced_by, new.plan_type AS new_plan, old.cancelled_at
--     FROM public.subscriptions old
--     JOIN public.subscriptions new ON new.user_id = old.user_id AND new.start_date = old.cancelled_at AND new.id <> old.id
--    WHERE old.status = 'cancelled';
--   (이 파일의 "기존 중복 정리"가 끝낸 행은 새 구독과 시각이 같지 않다 — 실행 시각의 cancelled_at으로 찾는다.)
--
-- 되돌리기 (순서 중요 — 인덱스 먼저):
--   1) DROP INDEX IF EXISTS public.uq_subscriptions_one_active_per_user;
--   2) 007_subscriptions.sql의 "4. record_confirmed_payment" 블록(CREATE OR REPLACE FUNCTION … $$;)을 다시 실행한 뒤
--      ALTER FUNCTION public.record_confirmed_payment(uuid, text, text, text, integer, integer) SET search_path = public, pg_temp;
--      (011이 고정한 search_path를 되살린다. 실행 권한은 CREATE OR REPLACE로 바뀌지 않는다.)
--   3) (선택) DROP FUNCTION IF EXISTS public.cancel_active_subscriptions(uuid);
--      새 서버는 이 함수가 없으면 예전 방식으로 해지하므로 지워도, 남겨도 된다.
--   4) NOTIFY pgrst, 'reload schema';
--   5) 정리로 끝낸 구독을 되살려야 할 때만(보통 필요 없다 — 사용자가 보는 요금제는 정리 전후가 같다).
--      반드시 1)로 인덱스를 지운 뒤에(남아 있으면 23505로 전체 실패), 확인 쿼리 ⑤로 표시를 남겼을 때만.
--      되살리는 것은 "정리가 끝낸 그대로인 행"뿐이다: ⑤의 표시가 있고 updated_at이 그 표시와 같으며(그 뒤 아무도 안 바꿨다),
--      그 사용자에게 정리가 남긴 행이 아직 활성일 때(그 뒤 사용자가 무료로 내렸거나 새 결제로 바꿨으면 그 선택을 따른다).
--      UPDATE public.subscriptions s
--         SET status = 'active', cancelled_at = b.cancelled_at, updated_at = NOW()
--        FROM public._backup_015_subscriptions b
--       WHERE b.id = s.id
--         AND b.repaired_at IS NOT NULL
--         AND s.status <> 'active'
--         AND s.updated_at = b.repaired_at
--         AND EXISTS (SELECT 1 FROM public._backup_015_subscriptions k
--                       JOIN public.subscriptions ks ON ks.id = k.id
--                      WHERE k.user_id = b.user_id AND k.repaired_at IS NULL AND ks.status = 'active');
--   되돌리면 중복 활성 구독이 다시 생길 수 있다. 새 서버는 그 상태에서도 무료로 내리기가 전부 해지한다.
-- =====================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- 정리 ~ 인덱스 생성 사이에 다른 쓰기가 끼지 않게 한다 (읽기는 막지 않는다)
LOCK TABLE public.subscriptions IN SHARE ROW EXCLUSIVE MODE;

-- -----------------------------------------------------
-- 1. record_confirmed_payment: 새 구독을 넣기 전에 같은 사용자의 다른 활성 구독을 끝낸다
--    007과 같은 점: 시그니처, 멱등(같은 조합의 confirmed → 기존 구독 그대로 반환, 아무것도 바꾸지 않음),
--    pending 전환, 그 밖의 충돌은 unique_violation(23505)이고 아무것도 남기지 않는다(대체도 함께 롤백).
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
  v_sub public.subscriptions;
BEGIN
  -- 같은 사용자의 구독 기록·해지를 직렬화한다 (715 = 이 용도의 잠금 분류 번호, 트랜잭션이 끝나면 풀린다)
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

  -- 이 사용자의 다른 활성 구독을 끝낸다 (새 구독이 대체). 기간이 지난 것은 expired로
  UPDATE public.subscriptions
     SET status = CASE WHEN end_date > NOW() THEN 'cancelled' ELSE 'expired' END,
         cancelled_at = CASE WHEN end_date > NOW() THEN NOW() ELSE cancelled_at END,
         updated_at = NOW()
   WHERE user_id = p_user_id AND status = 'active';

  INSERT INTO public.subscriptions (user_id, plan_type, status, amount, payment_key, start_date, end_date)
  VALUES (p_user_id, p_plan_type, 'active', p_amount, p_payment_key, NOW(), NOW() + make_interval(days => p_period_days))
  RETURNING * INTO v_sub;

  IF v_existing.id IS NOT NULL THEN
    UPDATE public.payments
       SET status = 'confirmed', subscription_id = v_sub.id, updated_at = NOW()
     WHERE id = v_existing.id;
  ELSE
    -- payment_key가 다른 주문에 이미 쓰였으면 여기서 유니크 위반 → 전체 롤백 (새 구독도, 대체도 남지 않음)
    INSERT INTO public.payments (user_id, order_id, payment_key, plan_type, amount, status, subscription_id)
    VALUES (p_user_id, p_order_id, p_payment_key, p_plan_type, p_amount, 'confirmed', v_sub.id);
  END IF;

  RETURN v_sub;
END;
$$;

-- -----------------------------------------------------
-- 2. cancel_active_subscriptions: 사용자의 활성 구독 전부 해지 (무료로 내리기 — 결제는 취소 표시하지 않는다)
--    cancelled_count: 이번에 해지한 수(기간이 남아 있던 것). 기간이 지난 active는 expired로 정리하고 세지 않는다.
--    remaining_active: 해지 뒤에도 남은 유효 활성 구독 수 — 0이어야 한다. 서버는 이 값과 재조회로 실제 상태를 답한다.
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

  UPDATE public.subscriptions s
     SET status = 'expired', updated_at = NOW()
   WHERE s.user_id = p_user_id AND s.status = 'active' AND s.end_date <= NOW();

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

-- 함수는 서버(service_role)만 실행 (Supabase 기본 권한이 새 함수에 anon/authenticated EXECUTE를 붙인다 → 명시적으로 회수)
REVOKE ALL ON FUNCTION public.record_confirmed_payment(UUID, TEXT, TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_active_subscriptions(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_confirmed_payment(UUID, TEXT, TEXT, TEXT, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_active_subscriptions(UUID) TO service_role;

-- -----------------------------------------------------
-- 3. 기존 중복 정리: 사용자당 활성 구독 하나만 남긴다
--    남기는 것: 기간이 남은 것 우선, 그중 가장 최근(created_at, 같으면 id) — 서버 /subscription이 보여 주던 것과 같다.
--    나머지: 기간이 남았으면 cancelled(+cancelled_at), 지났으면 expired. 결제 행은 건드리지 않는다.
--    중복이 없으면 아무 행도 바꾸지 않는다(재실행 안전).
-- -----------------------------------------------------
DO $$
DECLARE
  v_users INTEGER;
  v_cancelled INTEGER;
  v_expired INTEGER;
  v_left INTEGER;
BEGIN
  SELECT count(*)::int INTO v_users
    FROM (SELECT user_id FROM public.subscriptions WHERE status = 'active'
           GROUP BY user_id HAVING count(*) > 1) d;

  WITH ranked AS (
    SELECT id,
           row_number() OVER (PARTITION BY user_id
                              ORDER BY (end_date > NOW()) DESC, created_at DESC, id DESC) AS rn
      FROM public.subscriptions
     WHERE status = 'active'
  ), ended AS (
    UPDATE public.subscriptions s
       SET status = CASE WHEN s.end_date > NOW() THEN 'cancelled' ELSE 'expired' END,
           cancelled_at = CASE WHEN s.end_date > NOW() THEN NOW() ELSE s.cancelled_at END,
           updated_at = NOW()
      FROM ranked r
     WHERE r.id = s.id AND r.rn > 1
    RETURNING s.status
  )
  SELECT count(*) FILTER (WHERE status = 'cancelled')::int, count(*) FILTER (WHERE status = 'expired')::int
    INTO v_cancelled, v_expired
    FROM ended;

  SELECT count(*)::int INTO v_left
    FROM (SELECT user_id FROM public.subscriptions WHERE status = 'active'
           GROUP BY user_id HAVING count(*) > 1) d;

  RAISE NOTICE '015: 활성 구독이 2개 이상이던 사용자 %명 — 끝낸 구독 %건(cancelled %, expired %), 정리 뒤 중복 사용자 %명',
    v_users, v_cancelled + v_expired, v_cancelled, v_expired, v_left;

  IF v_left <> 0 THEN
    RAISE EXCEPTION '015: 중복 활성 구독이 남아 있다(%명) — 인덱스를 만들지 않고 중단', v_left;
  END IF;
END $$;

-- -----------------------------------------------------
-- 4. 사용자당 활성 구독 하나 (부분 유니크 인덱스)
-- -----------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscriptions_one_active_per_user
  ON public.subscriptions (user_id) WHERE status = 'active';

COMMENT ON INDEX public.uq_subscriptions_one_active_per_user IS
  '사용자당 활성 구독은 하나 (015). 새 결제는 record_confirmed_payment가 앞 구독을 끝낸 뒤 넣는다';

COMMIT;

-- PostgREST 스키마 캐시 갱신 (새 함수를 바로 인식. 갱신 전에는 서버가 예전 방식으로 해지한다)
NOTIFY pgrst, 'reload schema';

DO $$
BEGIN
  RAISE NOTICE '015_single_active_subscription.sql 마이그레이션 완료!';
END $$;
