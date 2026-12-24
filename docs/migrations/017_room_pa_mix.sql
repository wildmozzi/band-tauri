-- =====================================================
-- BandSpace Audience PA Mix Migration
-- Version: 017
-- Description: 관객 PA(관람 방송 전용 믹스) 방 단위 저장 (P2-30)
--
-- 설계: docs/overhaul/audience-pa-design.md 1.3절·6절.
-- 서버(server/src/repositories/paMixRepository.ts, signaling/paMix.ts)만 쓴다.
--
-- **운영 실행은 사람 승인 후에만 한다**(코드 병합과 따로). 실행 전에도 서버는 뜬다:
--   - 서버는 이 테이블이 없으면(42P01·PGRST205) 그 프로세스의 저장만 끄고 PA를 메모리로만 돌린다
--     (방이 비거나 서버가 재시작하면 전원 기본값). 10분마다 다시 확인해 테이블이 생기면 저장을 켠다.
--   - 옛 서버는 이 테이블을 읽지 않는다. rooms·기존 함수·정책에는 손대지 않는다.
--   → 서버 배포와 이 파일 실행은 어느 쪽이 먼저여도 된다. 먼저 실행해 두면 배포 직후부터 저장된다.
--
-- 보안:
--   - room_secrets(008)와 같은 모양이다: RLS를 켜고 정책을 두지 않으며 PUBLIC·anon·authenticated 권한을 모두 회수한다
--     → service_role(서버)만 접근. 클라이언트는 Supabase로 직접 읽지도 쓰지도 못한다
--     (조회·조절 거부를 서버 한 곳에서만 판단한다 — 권한 없는 사람에게는 PA 값이 보이지 않아야 한다).
--   - rooms에 열을 더하지 않는 이유: rooms는 클라이언트가 읽는 테이블(목록·실시간 구독)이라 값이 모두에게 보인다.
--   - mix의 열쇠는 userId다. 값은 서버가 검증해 쓴다(gain 0..4, pan −1..1, 채널 32개 상한). 크기 상한 8 KB.
--
-- 재실행 안전(IF NOT EXISTS, REVOKE·GRANT는 반복해도 같다). 기존 행·다른 테이블을 바꾸지 않는다 — 백업 불필요.
--
-- 되돌리기:
--   DROP TABLE IF EXISTS public.room_pa_mix;
--   다른 객체가 이 테이블을 참조하지 않는다(함수·뷰·정책·트리거 없음). 잃는 것은 저장된 PA 설정뿐이고(전원 기본값으로 돌아감)
--   새 서버는 "테이블 없음"으로 메모리 동작을 이어 간다. 되돌린 뒤 이 파일을 다시 실행해도 된다.
--   방을 지우면 ON DELETE CASCADE로 그 방의 행도 지워진다.
-- =====================================================

CREATE TABLE IF NOT EXISTS public.room_pa_mix (
  room_id    UUID PRIMARY KEY REFERENCES public.rooms(id) ON DELETE CASCADE,
  mix        JSONB NOT NULL CHECK (pg_column_size(mix) <= 8192),
  updated_by UUID,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.room_pa_mix IS '관객 PA(관람 방송 전용 믹스) 방 단위 저장. service_role(서버)만 접근';
COMMENT ON COLUMN public.room_pa_mix.mix IS '{ v: 1, master: { gain }, channels: { <userId>: { gain, pan, muted } } } — 기본값인 채널은 없다';
COMMENT ON COLUMN public.room_pa_mix.updated_by IS '마지막으로 바꾼 사용자(기록용, 참조 제약 없음)';

ALTER TABLE public.room_pa_mix ENABLE ROW LEVEL SECURITY;
-- 정책 없음 = anon/authenticated는 어떤 행도 볼 수 없다. 권한도 회수한다(PUBLIC 포함)
REVOKE ALL ON public.room_pa_mix FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.room_pa_mix TO service_role;
