# Database Migration Guide

> 운영 반영(007~017)의 전체 순서·백업·확인·되돌리기는 [../DEPLOY-CUTOVER.md](../DEPLOY-CUTOVER.md)에 한데 모았다. 아래 각 절은 마이그레이션별 세부 점검의 원본이다.

## 📝 마이그레이션 실행 방법

### 1단계: Supabase Dashboard 접속

1. [Supabase Dashboard](https://supabase.com/dashboard) 접속
2. 프로젝트 선택: 해당 프로젝트
3. 왼쪽 메뉴에서 **SQL Editor** 클릭

### 2단계: SQL 파일 실행

#### 마이그레이션 001: 테이블 생성

1. **New query** 버튼 클릭
2. `001_create_tables.sql` 파일 내용 복사
3. SQL Editor에 붙여넣기
4. **Run** 버튼 클릭 (또는 Ctrl/Cmd + Enter)
5. 성공 메시지 확인

#### 마이그레이션 002: RLS 정책 설정

1. **New query** 버튼 클릭
2. `002_setup_rls.sql` 파일 내용 복사
3. SQL Editor에 붙여넣기
4. **Run** 버튼 클릭
5. 성공 메시지 확인

### 3단계: 마이그레이션 확인

아래 SQL을 실행해서 테이블이 제대로 생성되었는지 확인:

```sql
-- 모든 테이블 목록 확인
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public'
ORDER BY table_name;

-- 각 테이블의 레코드 수 확인
SELECT
  'profiles' as table_name, COUNT(*) as count FROM profiles
UNION ALL
SELECT 'rooms', COUNT(*) FROM rooms
UNION ALL
SELECT 'posts', COUNT(*) FROM posts
UNION ALL
SELECT 'comments', COUNT(*) FROM comments
UNION ALL
SELECT 'marketplace', COUNT(*) FROM marketplace
UNION ALL
SELECT 'recordings', COUNT(*) FROM recordings
UNION ALL
SELECT 'messages', COUNT(*) FROM messages;
```

예상 결과:
- profiles: 1개
- rooms: 1개
- posts: 0개
- comments: 0개
- marketplace: 0개
- recordings: 0개
- messages: 0개

## 🔒 011: 함수·RLS 보안 보강 (P3-5c)

`011_harden_functions.sql` — **운영 실행은 사람 승인 후**. 001~010 다음에 실행한다. 재실행 안전하며,
앞선 마이그레이션(예: 008, 010)을 011 뒤에 실행했다면 011을 한 번 더 실행한다(새로 만든 함수의 기본 권한 회수).

### ⚠️ 운영 실행 순서 (반드시 이 순서)

011은 `profiles`의 email·phone 등을 클라이언트에서 읽지 못하게 한다. 예전 클라이언트는 댓글 조회·수정에서
`profiles:author_id (nickname, email)`를 임베드하므로, **011을 먼저 실행하면 그 클라이언트의 댓글 기능이 전부
`42501 permission denied`로 실패한다** (PR #18 리뷰 H1).

1. [ ] 새 클라이언트 배포: 데스크톱(Tauri) 업데이트와 웹 관람 빌드, **indigomuse.art의 band-web 구버전 포함**
2. [ ] 구버전 데스크톱이 충분히 사라질 때까지 기다린다 (자동 업데이트 적용 확인)
3. [ ] 007~010 중 아직 운영에 없는 것을 실행한다
4. [ ] 011을 실행한다. 3을 011 뒤에 했다면 011을 다시 실행한다
5. [ ] 아래 확인 쿼리 1·2·3을 실행한다

규칙:
- 새 함수는 아래 템플릿대로 `FROM PUBLIC, anon, authenticated`로 권한을 회수한다
- 클라이언트가 `profiles`의 새 컬럼을 읽게 되면 **같은 PR의 마이그레이션에서 `GRANT SELECT (컬럼) ON public.profiles TO anon, authenticated`도 한다**.
  공개 목록 밖 컬럼은 기본 비공개다. `server/test/migration-011.test.ts`가 client/server 소스의 profiles 조회 컬럼을 공개 목록과 대조해 빠뜨리면 실패한다

Supabase는 public에 새로 만든 함수·테이블에 anon/authenticated 권한을 **기본으로** 준다.
`REVOKE ... FROM PUBLIC`만으로는 회수되지 않으므로 새 함수는 항상 아래 형태로 권한을 정한다:

```sql
CREATE OR REPLACE FUNCTION public.f(...) ... SET search_path = public, pg_temp AS $$ ... $$;
REVOKE ALL ON FUNCTION public.f(...) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.f(...) TO service_role;  -- 클라이언트가 불러야 할 때만 anon/authenticated 추가
```

점검 결과 (011 적용 후 상태):

| 대상 | 발견 | 조치 |
|---|---|---|
| `increment/decrement_participants` (005) | SECURITY DEFINER + search_path 미고정 + anon/authenticated EXECUTE → 누구나 아무 방 인원 수 조작 | INVOKER 전환, 인자 검증(NULL·없는 방 → 오류, 0 미만 금지), service_role만 |
| `cleanup_expired_stem_separations` (006) | SECURITY DEFINER, authenticated EXECUTE | INVOKER 전환, service_role만, search_path 고정 |
| `record_confirmed_payment`, `cancel_subscription` (007), `set_room_password` (008) | 권한은 서버 전용으로 맞음, search_path에 pg_temp 미고정 | search_path 고정, 권한 재확인 |
| `get_room` (008) | 의도된 공개 RPC (초대 링크) | search_path 고정, anon/authenticated 유지 |
| 트리거 함수 (`update_updated_at_column`, `rooms_guard_has_password`, 010 집계·가드) | 기본 권한으로 직접 EXECUTE 가능, 일부 search_path 미고정 | search_path 고정, 직접 EXECUTE 회수(트리거 동작은 그대로) |
| `rooms.current_participants` | 방장이 클라이언트에서 임의 값 UPDATE 가능. 008 미적용 운영에서는 클라이언트 방 INSERT로도 임의 값 | 트리거(BEFORE INSERT OR UPDATE)로 서버(service_role)만 변경(클라이언트 INSERT는 0), 음수 금지 CHECK. 방장 버튼은 '참여자 수 새로고침'(서버 값 다시 읽기) |
| `profiles` | SELECT USING(true) → email·phone·birth_date·gender·name이 anon에게 공개 | 행 공개 유지(방장·댓글 작성자 닉네임), 컬럼 단위 SELECT: id·nickname·audio_settings·avatar_url·created_at·updated_at만. 댓글 임베드는 nickname만 읽도록 클라이언트 수정 |
| `stem_separations` | INSERT WITH CHECK(true) → anon도 임의 user_id로 삽입, user_id NULL 행이 모두에게 보임 | INSERT 정책·권한 제거(서버만), SELECT 본인 행만 |
| `messages` | 수신자 UPDATE가 행 전체 허용 → 내용·sender_id 위조 | 수신자는 `is_read` 컬럼만 UPDATE |
| `post_likes` | 대시보드에서 만든 테이블, RLS 보장 없음 | RLS 활성, 정책이 없을 때만 010과 같은 기본 정책 |
| `subscriptions`/`payments`/`payment_orders`/`room_secrets` | 본인 SELECT 또는 서버 전용 — 문제 없음 | 변경 없음 |
| `posts`/`comments`/`marketplace`/`recordings` | 쓰기는 작성자만(UPDATE USING이 WITH CHECK로도 적용) — 문제 없음. `views_count` 등 집계는 작성자가 바꿀 수 있음(자기 글, 낮음) | 변경 없음 (likes/comments 집계는 010) |

운영 실행 후 확인 쿼리:

```sql
-- anon/authenticated가 실행할 수 있는 public 함수 → get_room 하나여야 한다
SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
-- search_path가 고정되지 않은 public 함수 (011 목록 밖의 대시보드 함수가 나오면 따로 검토)
SELECT p.oid::regprocedure, p.proconfig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND NOT coalesce(p.proconfig::text LIKE '%search_path%', false);
-- RLS가 꺼진 public 테이블 → 0행이어야 한다
SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity;
```

## 🖼️ 012: 게시글 쓰기를 서버 API로만 (P3-10d)

`012_posts_server_writes.sql` — **운영 실행은 사람 승인 후, 새 클라이언트 배포 후에만**. 재실행 안전.

게시글 작성·수정은 서버 API(`POST /api/posts`, `PUT /api/posts/:id`)가 이미지 참조를 검증한 뒤 service_role로 쓴다
(`posts.images`에 검증 완료 업로드만 — 외부 URL·남의 이미지·미검증 업로드 거부). 012는 클라이언트(anon/authenticated)의
posts INSERT/UPDATE 정책과 권한을 없앤다. 조회·삭제·좋아요·댓글은 그대로 클라이언트가 한다.

### ⚠️ 운영 실행 체크리스트 (012 + P3-10b 버킷 정책 — 하나의 묶음, 반드시 이 순서)

예전 클라이언트는 posts를 직접 INSERT/UPDATE하고, post-images 버킷에도 직접 올린다.
**012를 먼저 실행하면 그 클라이언트의 글쓰기·글 수정이 전부 실패한다.**
**버킷 INSERT 정책이 남아 있으면 012 뒤에도 "최종 경로에 있음 = 서버 검증 통과"가 성립하지 않는다** — 사용자가 본인 폴더에
서버 형식 이름으로 아무 바이트(매직바이트·크기 검사 없이)를 직접 올린 뒤 `/api/posts`에 붙일 수 있다(supabase 드라이버로 운영하는 동안).
그래서 012와 버킷 정책 제거(P3-10b의 해당 항목)는 같은 사람 확인 묶음으로 실행한다.

**실행 전 조건** (모두 체크돼야 4단계로 간다)

1. [ ] 서버 배포 (`/api/posts` 포함) — 012 전에도 새 API는 동작한다(service_role)
2. [ ] 새 클라이언트 배포: 데스크톱(Tauri) 업데이트와 웹 관람 빌드, **indigomuse.art의 band-web 구버전 포함**
3. [ ] 구버전이 충분히 사라졌는지 확인. 판단 기준(둘 다):
   - 배포 후 최소 7일 경과, 그리고 최근 3일 동안 새로 생긴 `posts` 행 수가 같은 기간 서버 로그의 `POST /api/posts` 201 응답 수와 같다
     (직접 INSERT한 글이 없다). `SELECT count(*) FROM posts WHERE created_at > now() - interval '3 days';`
   - 데스크톱 최소 버전을 강제(업데이트 필수)했다면 그 시점 이후로 충분하다
4. [ ] 데이터 확인: 새 입력 규칙을 넘는 예전 글 수(참고용 — 서버는 이런 글도 바뀌지 않은 값은 그대로 두고 수정할 수 있게 한다)
   ```sql
   SELECT count(*) FROM posts
    WHERE length(title) > 200 OR length(content) > 20000
       OR cardinality(tags) > 20 OR cardinality(images) > 5
       OR instrument NOT IN ('vocal','guitar','bass','keyboard','drums','other')
       OR category NOT IN ('session','collab','beta','feedback','general');
   ```

**실행** (같은 작업 창에서 연달아)

5. [ ] post-images 버킷 INSERT 정책 제거 (P3-10b): Storage 정책 확인 → 쓰기 정책 삭제
   ```sql
   -- 정의(qual·with_check)까지 결과를 저장한 뒤 DROP한다(되돌리기용, DEPLOY-CUTOVER.md 6단계)
   SELECT policyname, cmd, roles, permissive, qual, with_check FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd IN ('INSERT', 'UPDATE', 'ALL')
      AND (coalesce(qual, '') || coalesce(with_check, '')) ILIKE '%post-images%';
   -- 나온 정책마다: DROP POLICY "<policyname>" ON storage.objects;
   ```
   (서버 업로드는 service_role이라 영향 없음. 버킷 file_size_limit 5MB·allowed_mime_types는 P3-10b 다른 항목)
6. [ ] 012를 실행한다. `FOR ALL policy` 오류가 나면 그 정책을 검토(쓰기 허용 여부)한 뒤 다시 실행

**확인**

7. [ ] 확인 쿼리(012 파일 끝): posts INSERT/UPDATE 정책 0개, anon/authenticated INSERT·UPDATE 권한 false
8. [ ] 5단계 조회를 다시 실행해 0행인지 확인
9. [ ] 감사: 012 이전에 직접 쓴 미검증 이미지 참조 수 (0이 아니면 해당 글을 검토)
   ```sql
   SELECT id, author_id, images FROM posts p
    WHERE EXISTS (
      SELECT 1 FROM unnest(p.images) AS u(url)
       WHERE u.url NOT LIKE '%/post-images/' || p.author_id || '/%'
    );
   ```

참고: 012 전까지는 예전 클라이언트가 여전히 posts를 직접 쓸 수 있다(검증 우회 가능). 그 기간에 쓴 참조는 수정 시 "기존 이미지"로 유지된다 → 9단계로 확인.

## 👥 013: 방 정원 범위 CHECK 2~20 (P3-10g)

`013_room_capacity_check.sql` — **운영 실행은 사람 승인 후**. 001~012 다음에 실행한다(012와 독립이라 012보다 먼저 실행해도 된다). 한 트랜잭션, 재실행 안전.

`rooms.max_participants`(관람 포함 정원)를 2~20으로 제한한다. 서버 방 생성 스키마·WS 정원 상한·클라이언트 선택지와 같은 범위다.
방 설정은 클라이언트가 직접 UPDATE하므로 이 제약이 없으면 UI 밖에서 0·50 같은 값이 들어가 목록 표시(`3/50명`)와 서버 실효 정원(20)이 어긋난다.

1. [ ] 실행 전 확인
   - 범위 밖 행 수. 013은 다음처럼 보정한다:
     - 0·음수·21 이상 → 20: 서버가 이미 상한 20으로 강제하던 값이라 입장 동작은 그대로다.
     - **1 → 2: 동작 변경.** 이전 서버는 정원 1(방장 혼자)로 강제했다. 1은 새 범위 밖이라 가장 가까운 유효값 2로 올린다(20으로 넓히지 않는다). P3-10g 서버도 1을 2로 읽는다.
       `max_participants = 1` 행이 있으면 해당 방장에게 알릴지 먼저 정하고 실행한다.
   ```sql
   SELECT max_participants, count(*) FROM rooms
    WHERE max_participants NOT BETWEEN 2 AND 20 GROUP BY 1;
   ```
   - 기존 CHECK 제약. rooms는 이 리포 마이그레이션 밖(대시보드)에서 만들어져 `max_participants`를 다루는 CHECK가 다른 이름으로 이미 있을 수 있다.
     013은 `rooms_max_participants_range`라는 **이름**으로만 존재를 확인한다. 같은 이름이 다른 정의로 있으면 조용히 건너뛰고, 다른 이름의 제약은 그대로 공존한다.
     결과에 2~20과 충돌하는 제약(예: `max_participants <= 10`)이 있으면 실행 전에 처리 방법을 정한다.
   ```sql
   SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
    WHERE conrelid = 'public.rooms'::regclass AND contype = 'c';
   ```
2. [ ] 013 실행. `lock_timeout`(5초)으로 실패하면 트래픽이 적을 때 다시 실행
3. [ ] 확인: 파일 끝 확인 쿼리 — 제약 1행, 범위 밖 0행
4. [ ] 구버전 클라이언트가 범위 밖 값으로 방 설정을 저장하면 이제 DB가 거부한다(UI 선택지는 원래 2~20이라 정상 경로는 영향 없음)

### (선택) 기존 글 작성자 이름에서 이메일 앞부분 지우기 (P3-10g)

P3-10g부터 서버는 닉네임이 없으면 `posts.author_name`을 `'User'`로 저장한다(이메일 앞부분을 공개하지 않음).
그 전(예전 클라이언트·P3-10d 서버)에 이메일 앞부분으로 저장된 행은 남아 있다. **운영 실행은 사람 승인 후**, SQL Editor(`postgres`)에서:
```sql
-- 대상 수 확인
SELECT count(*) FROM public.posts p JOIN auth.users u ON u.id = p.author_id
 WHERE p.author_name = split_part(u.email, '@', 1);
-- 닉네임(없으면 'User')으로 교체. posts updated_at 트리거가 있으면 수정 시각이 바뀐다
UPDATE public.posts p
   SET author_name = COALESCE(NULLIF(trim(pr.nickname), ''), 'User')
  FROM auth.users u LEFT JOIN public.profiles pr ON pr.id = u.id
 WHERE u.id = p.author_id AND p.author_name = split_part(u.email, '@', 1);
```

## 🖼️ 014: 프로필 사진 버킷 + 예전 base64 사진 정리 (P2-12)

`014_avatars_bucket.sql` — **운영 실행은 사람 승인 후**. 한 트랜잭션, 재실행 안전.
프로필 사진을 base64로 auth `user_metadata.profile_photo`에 넣던 방식을 없앤다(사진이 JWT에 실려 요청·WS 인증이 무겁고, 서버 토큰 상한 8KB를 넘으면 인증 실패).
이제 사진은 `avatars` 버킷에 서버 서명 URL로 올리고, 서버가 **`app_metadata.profile_photo_url`**에 URL만 쓴다(`/api/storage/avatars`, docs/overhaul/storage.md). app_metadata는 service_role만 쓸 수 있어 사용자가 임의 URL로 바꿀 수 없다.

**토큰이 이미 8KB를 넘은 사용자**는 우리 서버 API가 모두 401이라 새 업로드로는 복구할 수 없다. 새 클라이언트는 로그인·세션 복원 때 `user_metadata.profile_photo`가 있으면 Supabase에 직접 `profile_photo: null`을 쓰고 토큰을 새로 받는다(`features/auth/legacyProfilePhoto.ts`). 새 앱으로 아직 로그인하지 않은 사용자는 014 UPDATE로만 정리되므로 **UPDATE 부분은 버킷과 별개로 먼저 실행해도 된다**.

1. [ ] 서버 배포 (`/api/storage/avatars` — 버킷이 없으면 업로드 URL 발급이 500으로 실패할 뿐 다른 기능엔 영향 없음)
2. [ ] **supabase 드라이버일 때** 014 실행 → `avatars` 버킷(공개 읽기, 2MB, jpeg/png/webp). **쓰기 정책(INSERT/UPDATE)은 만들지 않는다** — 서명 PUT은 정책 없이 동작하고, 정책이 있으면 서버 검증을 건너뛴 업로드가 생긴다.
   s3 드라이버(R2 등)면 버킷 생성 부분은 필요 없다(`S3_BUCKET` 안 `avatars/` 접두사). 대신 버킷 CORS(PUT·GET, content-type)가 `avatars/`에도 적용되는지 확인한다.
   014 뒷부분(base64 정리 UPDATE)은 드라이버와 무관하게 필요하다.
3. [ ] 확인: 파일 끝 확인 쿼리 — 버킷 1행, data: 사진 0행, 쓰기 정책 0행. 쓰기 정책 쿼리는 `avatars`를 언급하는 정책뿐 아니라 **bucket_id 조건이 없는** INSERT/UPDATE/ALL 정책(예: `(storage.foldername(name))[1] = auth.uid()::text`만 보는 예전 범용 정책)도 나열한다 — 그런 정책이 있으면 avatars에 직접 올려 서버 검증을 건너뛸 수 있다. 나온 정책은 012 체크리스트 5단계처럼 검토 후 `DROP POLICY` 또는 `bucket_id` 조건 추가
4. [ ] 새 클라이언트 배포. 예전 클라이언트는 여전히 base64를 metadata에 쓸 수 있다(새 클라이언트는 읽지 않음) → 예전 앱이 사라질 때까지 014의 UPDATE 부분은 다시 실행해도 된다
5. [ ] 실기기 확인: 프로필 화면에서 사진 변경 → 내비게이션 아이콘 표시, 다시 로그인해도 유지, 닉네임·소개 그대로, 개발자 도구에서 access token 길이가 수 KB 이하. 예전 앱으로 큰 사진을 넣은 계정으로 새 앱 로그인 → `profile_photo`가 사라지고 API가 정상인지

### 014 되돌리기
- base64 삭제(UPDATE)는 **되돌릴 수 없다**(의도된 동작 — 새 클라이언트는 그 값을 쓰지 않는다). 남겨 두려면 실행 전에 백업:
  ```sql
  CREATE TABLE public._backup_014_profile_photo AS
    SELECT id, raw_user_meta_data -> 'profile_photo' AS profile_photo FROM auth.users WHERE raw_user_meta_data ? 'profile_photo';
  -- 확인 후 DROP TABLE public._backup_014_profile_photo;  (사진 원본이 담긴 테이블이라 오래 두지 말 것, RLS 없는 public 테이블)
  ```
- 버킷: `DELETE FROM storage.buckets WHERE id = 'avatars';` — 객체가 남아 있으면 실패하므로 대시보드(Storage)에서 먼저 비운다. 비우면 사용자 사진이 사라지고 `app_metadata.profile_photo_url`은 깨진 URL이 된다(표시는 깨진 이미지).

## 💳 015: 사용자당 활성 구독 하나 (PR #288 리뷰 H-1)

`015_single_active_subscription.sql` — **운영 실행은 사람 승인 후**. 007 다음이면 언제든(011과 순서 무관 — 015가 자기 함수의 `search_path`·권한을 직접 고정한다). 한 트랜잭션, 재실행 안전.

고치는 문제: 007의 `record_confirmed_payment`가 새 구독을 넣을 때 기존 활성 구독을 끝내지 않아 Standard → Pro 뒤 활성 구독이 2개였다. 무료로 내리면 최신 1개만 해지돼, "무료로 변경되었습니다" 뒤 새로고침하면 다시 유료였다.

015가 하는 일(자세한 설명·표시 규칙은 파일 머리 주석):
- `record_confirmed_payment`(시그니처 그대로): 새 구독을 넣기 전에 같은 트랜잭션에서 그 사용자의 다른 활성 구독을 끝낸다. 기간이 남은 것은 `cancelled` + `cancelled_at`(= 새 구독의 `start_date`), 기간이 지난 것은 `expired`. 결제 행(`payments`)은 `confirmed` 그대로(환불 없음). **새 컬럼·새 상태값 없음.**
- `cancel_active_subscriptions(p_user_id)`(신규, 서버 전용): 활성 구독 전부 해지 + (해지한 수, 남은 수) 반환. 무료로 내리기가 쓴다.
- 기존 중복 정리: 사용자당 가장 최근 활성 구독 하나만 남긴다(사용자가 보던 요금제 그대로). 건수를 NOTICE로 출력한다.
- 부분 유니크 인덱스 `uq_subscriptions_one_active_per_user (user_id) WHERE status = 'active'`.
- 동시성: 두 함수가 사용자별 advisory lock으로 한 줄로 선다. 인덱스는 그 밖의 경로(수동 SQL 등)를 막는 안전망이다.

### 서버 배포와의 순서 — 무관

| 조합 | 동작 |
|---|---|
| 새 서버 + 015 전 DB | 무료로 내리기: 함수가 없으면(`PGRST202`) 예전 `cancel_subscription`으로 활성 구독이 없어질 때까지 하나씩 해지 → 실제로 무료. 유료 → 유료 변경은 여전히 중복 활성 구독을 만든다(015가 고친다) |
| 예전 서버 + 015 뒤 DB | 시그니처가 같아 그대로 동작. 활성 구독이 하나뿐이라 예전의 "최신 1개 해지"도 완전한 해지가 된다 |
| 새 서버 + 015 뒤 DB | 목표 상태 |

`server/test/migration-015.test.ts`가 세 조합과 "서버가 도는 중에 015 적용"을 실제 Postgres(PGlite)에서 실행한다. 권장 순서는 **서버 먼저, 그다음 015**(서버만으로 H-1 증상이 사라지고, 015가 중복 자체를 없앤다)이지만 반대여도 깨지는 것은 없다.

### 실행 체크리스트

1. [ ] 결제가 없는 시간에 한다(실행 순간 진행 중이던 승인은 자동 환불 + "다시 시도" 안내가 될 수 있다 — 파일 머리 "인덱스가 위험한 경로").
2. [ ] 실행 전 확인(읽기만) — 정리될 대상을 미리 본다:
   ```sql
   SELECT user_id, count(*) AS active, array_agg(plan_type ORDER BY created_at) AS plans
     FROM public.subscriptions WHERE status = 'active' GROUP BY user_id HAVING count(*) > 1;
   ```
   같이 볼 것 — 예전 버그로 "무료로 내렸는데 옛 유료 구독이 남은" 사용자. 활성 구독이 하나뿐이라 015의 정리 대상이 **아니다**(계속 유료로 보인다. 돈은 낸 구독이라 손해는 아니다). 결과를 기록해 두고 처리는 따로 정한다:
   ```sql
   SELECT a.user_id, a.id, a.plan_type, a.end_date FROM public.subscriptions a
    WHERE a.status = 'active' AND EXISTS (SELECT 1 FROM public.subscriptions c
      WHERE c.user_id = a.user_id AND c.status = 'cancelled' AND c.created_at > a.created_at);
   ```
3. [ ] 백업(파일 머리 "실행 전" — 중복 사용자의 활성 행만, `BEGIN; … COMMIT;` 한 덩어리로). 되돌릴 일이 없다고 판단되면 `DROP TABLE public._backup_015_subscriptions;`
4. [ ] `015_single_active_subscription.sql` 파일 전체 실행. Messages에 `015: 활성 구독이 2개 이상이던 사용자 N명 — 끝낸 구독 M건(...), 정리 뒤 중복 사용자 0명`이 나온다(Supabase SQL Editor는 NOTICE를 안 보여 줄 수 있다 — 건수는 2번 조회와 5번 ①로 확인한다). `lock_timeout`(5초)으로 실패하면 전체 롤백이니 다시 실행. `psql`로 실행하면 `-v ON_ERROR_STOP=1`을 붙인다(없으면 중간에 실패해도 마지막 "마이그레이션 완료!"가 찍힌다).
5. [ ] 확인 쿼리(파일 머리 ①~④): 중복 사용자 0, 인덱스 1행, 함수 `anon=false / authenticated=false / service_role=true` + `search_path` 고정, `m015_function = true`. 백업을 만들었으면 **바로 이어서** ⑤(정리가 끝낸 행에 `repaired_at` 표시) — 기대: 표시된 행 수 = 끝낸 구독 수, `repaired_at` 값 한 가지.
6. [ ] (선택) 앱에서: 테스트 계정으로 Standard → Pro 결제 뒤 `SELECT plan_type, status, cancelled_at FROM public.subscriptions WHERE user_id = '<id>' ORDER BY created_at;` → `standard/cancelled`, `pro/active`. 무료로 내리면 `active` 0행.

### 015 되돌리기 (순서 중요)

파일 머리 "되돌리기"가 원본이다. **인덱스를 먼저 지운다** — 함수만 007로 되돌리고 인덱스를 남기면 유료 → 유료 변경이 전부 `23505`(자동 환불)가 된다.
```sql
DROP INDEX IF EXISTS public.uq_subscriptions_one_active_per_user;
-- 그다음 007_subscriptions.sql의 "4. record_confirmed_payment" 블록을 다시 실행하고:
ALTER FUNCTION public.record_confirmed_payment(uuid, text, text, text, integer, integer) SET search_path = public, pg_temp;
NOTIFY pgrst, 'reload schema';
```
`cancel_active_subscriptions`는 남겨도 된다(새 서버는 있으면 쓰고, 없으면 예전 방식). 정리로 끝낸 구독은 보통 되살릴 필요가 없다(사용자가 보는 요금제가 같다). 꼭 필요하면 파일 머리 "되돌리기 5"를 **인덱스를 지운 뒤에** 실행한다. 되살리는 범위는 좁다: 실행 직후 ⑤로 표시한 행 중 그 뒤 아무도 바꾸지 않았고(`updated_at` = 표시 시각), 그 사용자에게 015가 남긴 구독이 아직 활성인 경우만. 015 뒤 사용자가 무료로 내렸거나 새 결제로 바꿨으면 그 선택이 남는다(`server/test/migration-015.test.ts`가 실행한다).

### 동시 승인 직접 확인 (선택, 연습용 DB에서만 — 자동 시험이 못 하는 부분)

자동 시험(PGlite)은 연결이 하나라 두 트랜잭션이 실제로 겹치는 경우를 실행하지 못한다. 연습용 DB(007 + 015 적용)에 `psql` 창 두 개로:
```sql
-- 준비(한 번): 실제 auth.users에 있는 테스트 사용자 id를 쓴다
\set uid '<테스트 사용자 uuid>'

-- 창 A
BEGIN;
SELECT plan_type, status FROM public.record_confirmed_payment(:'uid', 'race_order_a1', 'race_key_a1', 'standard', 2900, 30);
-- (커밋하지 않고 둔다)

-- 창 B — 창 A가 끝날 때까지 여기서 멈춰 있어야 한다(사용자별 advisory lock)
BEGIN;
SELECT plan_type, status FROM public.record_confirmed_payment(:'uid', 'race_order_b1', 'race_key_b1', 'pro', 6900, 30);

-- 창 A
COMMIT;
-- 창 B: 이제 결과가 나온다
COMMIT;

-- 확인: active는 1행(pro), standard는 cancelled
SELECT plan_type, status, cancelled_at FROM public.subscriptions WHERE user_id = :'uid' ORDER BY created_at;

-- 정리
DELETE FROM public.payments WHERE order_id IN ('race_order_a1', 'race_order_b1');
DELETE FROM public.subscriptions WHERE user_id = :'uid' AND payment_key IN ('race_key_a1', 'race_key_b1');
```

## 💳 016: 요금제 변경 규칙 — 업그레이드 크레딧·연장·예약 (P2-43 ⑧)

`016_plan_change_rules.sql` — **운영 실행은 사람 승인 후**. 007·009·015 다음(011과 순서 무관 — 016이 자기 함수의 `search_path`·권한을 직접 고정한다). 한 트랜잭션, 재실행 안전. 기존 행의 값은 바꾸지 않는다(제약·인덱스·컬럼·함수만) — 백업 불필요.

규칙(결제 한 번 = 30일 이용권, 자동결제 없음. `cur` = 지금 활성 구독):

| 고른 요금제 | 일어나는 일 | 결제 금액 |
|---|---|---|
| `cur`보다 상위 | 지금부터 새 30일, `cur`는 끝난다 | 가격(새) − 가격(`cur`) × 남은 시간/30일, **10원 올림** (예: 30,000/100,000원, 15일 남음 → 85,000원) |
| `cur`와 같음 | `cur`가 끝나는 시각부터 30일(**예약**) | 가격표 |
| `cur`보다 하위(유료) | `cur`가 끝나는 시각부터 30일(**예약**) | 하위 요금제 가격표 |
| 무료 | 지금 해지(환불 없음). **예약이 있으면 거절**(409 `SCHEDULED_EXISTS`) — 예약을 먼저 취소(전액 환불)해야 한다 | — |

- 예약은 사용자당 하나(`status = 'scheduled'` + 부분 유니크 인덱스). 시작 전 취소 = 전액 환불(`POST /api/payment/scheduled/cancel` — 토스 취소 뒤 행을 `cancelled`).
- 크레딧은 **남은 시간(ms) 비례**, `cur`의 **가격표 금액** 기준(실제 낸 금액이 아니라), 남은 시간은 0~30일로 자른다. 계산은 서버(`server/src/services/planChange.ts`)가 주문을 만들 때 하고 주문에 잠근다(`payment_orders.change_kind`·`base_subscription_id`·`credit_amount`). 승인 때 금액은 주문 금액과 같아야 한다.
- **예약이 활성이 되는 때**: 읽을 때 올린다. 서버의 모든 요금제 읽기가 `subscription_state(user)`이고, 이 함수가 사용자 잠금을 잡고 기간이 지난 활성 구독을 `expired`로, 예약을 `active`로 바꾼다(`promote_scheduled_subscription`). 그래서 주기 작업이 늦어도 답은 늘 맞고, 활성 구독은 언제나 하나다(015 인덱스 그대로). `cur`가 제 기한에 끝났으면 예약의 기간은 그대로(빈틈 없음), 일찍 끝났으면(환불 취소) 지금으로 당긴다.
- **주문 때와 상태가 달라졌으면 기록하지 않는다**: 지금의 활성 구독이 주문의 `base_subscription_id`와 다르면 `BS017`, 연장·예약인데 예약이 이미 있으면 `BS016`. 서버는 승인 전에 한 번 확인하고(409 `PLAN_STATE_CHANGED`, 토스에 가지 않음), 토스 승인 뒤에 걸리면 그 결제를 자동 취소(환불)한다. 같은 상태에서 만든 주문 두 개(업그레이드 둘, 연장 + 예약)가 동시에 승인돼도 하나만 남는다.
- **환불 취소(`POST /api/payment/cancel`·예약 취소)와 요금제 변경은 겹치지 않는다** (PR #291 리뷰 H1 — 겹치면 쓰던 이용권의 크레딧을 쓰고 그 이용권의 환불도 받았다). 순서는 **표시 → 토스 환불 → 행 취소**: 서버는 토스를 부르기 전에 `mark_subscription_cancel(id, true)`로 그 구독에 `cancel_requested_at`을 남기고(사용자 잠금 안, 구독이 아직 `active`·`scheduled`일 때만 — 이미 끝났으면 환불하지 않고 409 `PLAN_STATE_CHANGED`), `record_confirmed_payment`는 표시된 구독 위의 변경을 `BS017`로 거절한다(그 결제는 자동 환불). 표시가 있는 동안 견적·주문은 409 `CANCEL_IN_PROGRESS`. 토스가 환불을 거절하면(조회로 확인) 표시를 지우고 400, 결과를 모르면 표시를 남긴 채 503 `CANCEL_UNCERTAIN`. **표시는 저절로 풀리지 않는다**: 표시 뒤 서버가 죽거나 503이면 구독은 그대로 활성이고(환불이 됐든 안 됐든 잃는 돈·이용권 없음) 요금제 변경만 막힌다 — 사용자가 결제 취소를 다시 요청하면 토스 취소가 멱등이라 마저 끝난다. 오래 남은 표시 찾기: `SELECT id, user_id, cancel_requested_at FROM public.subscriptions WHERE cancel_requested_at IS NOT NULL AND status IN ('active','scheduled');` → 토스에서 그 결제가 취소됐으면 `SELECT public.cancel_subscription('<id>', true, '환불 마무리');`, 아니면 `SELECT public.mark_subscription_cancel('<id>', false);`.
- 새 이용권을 환불해도 앞서 대체된 이용권은 되살리지 않는다(다음 작업).

### 배포 순서: 서버 → 웹 → 016

웹은 서버의 `GET /api/payment/quote`를 쓴다. **서버를 먼저 배포한다.** 웹이 먼저 나가도(서버가 404) 웹은 #291 전처럼 동작한다 — 무료 사용자·다른 유료 요금제는 가격표 금액으로 결제, 지금 요금제는 "현재 플랜"으로 꺼짐(`client` `PlanChangeState = 'unsupported'`, 시험: `Payment.test.tsx`·`Pricing.test.tsx`·`payment-flow.e2e.ts`). 016과 서버의 순서는 무관하다:

| 조합 | 동작 |
|---|---|
| 새 서버 + 016 전 DB | `subscription_state`가 없으면(`PGRST202`) 예전 방식: 같은 요금제 주문은 409 `ALREADY_SUBSCRIBED`, 다른 유료 요금제는 가격표 금액으로 바로 대체(015 동작), 예약 없음. 주문에 새 컬럼을 쓰지 않는다. 화면은 서버 견적 그대로 "지금 변경"으로 보인다 |
| 예전 서버 + 016 뒤 DB | 함수 시그니처가 같고 예전 서버의 주문은 `change_kind`가 NULL이라 015와 같은 동작. 새 서버가 만든 예약이 있는 채로 서버만 되돌리면 예약은 남되 보이지 않고 무료로 내리기가 500으로 거절된다 → 서버를 다시 올리거나 되돌리기 1번 |
| 새 서버 + 016 뒤 DB | 목표 상태 |
| 새 서버가 도는 중에 016 적용 | 적용 전에 만든 주문은 예전 방식으로 기록되고, 그 뒤 주문부터 새 규칙 |

`server/test/migration-016.test.ts`가 네 경우를 실제 Postgres(PGlite) + 실제 HTTP 서버로 실행한다. 권장 순서는 **서버 먼저, 그다음 016**(그 사이 사용자는 예전 동작을 본다).

### 실행 체크리스트

1. [ ] 결제가 없는 시간에. 파일 머리 "실행 전 확인" ⓐ(015 적용 = true) ⓑ(status CHECK) ⓒ(pending 결제 0) ⓓ(**만료 전 미결 주문 0** — `SELECT count(*) FROM public.payment_orders WHERE expires_at > now() AND confirm_attempted_at IS NULL;` 0이 아니면 30분 기다렸다 다시. 016 전에 발급된 주문은 승인 전 상태 검사를 건너뛴다).
2. [ ] `016_plan_change_rules.sql` 파일 전체 실행. `lock_timeout`(5초)으로 실패하면 전체 롤백이니 다시 실행. `psql`이면 `-v ON_ERROR_STOP=1`.
3. [ ] 확인 쿼리(파일 머리 ①~⑦): CHECK에 `scheduled`, 인덱스 2행, 주문 컬럼 3개, 함수 6개(`mark_subscription_cancel` 포함) `anon=false / authenticated=false / service_role=true` + `search_path` 고정, `m016_function = true`, 활성 둘·예약 둘인 사용자 0, `subscriptions.cancel_requested_at` 컬럼 1행.
4. [ ] 서버 로그에 `subscription_state` 관련 오류가 없는지, 요금제 화면에서 유료 테스트 계정의 카드가 "30일 연장"·"지금 업그레이드"로 보이는지.

### 016 되돌리기 (순서 중요)

파일 머리 "되돌리기" 1~6. 요점: **예약 행이 0이어야 한다**(있으면 환불·취소하거나 시작할 때까지 기다린다) → 015 파일 전체 재실행 + 007의 `cancel_subscription` 블록 재실행(+ `search_path` 고정) → `subscription_state`·`promote_scheduled_subscription`·`mark_subscription_cancel` 삭제 → 예약 인덱스 삭제 + CHECK를 세 값으로 → `NOTIFY pgrst, 'reload schema';`. 주문 컬럼은 남겨도 된다. `migration-016.test.ts`가 되돌린 뒤 새 서버가 예전 방식으로 도는 것을 실행한다.

### 동시 승인 직접 확인 (선택, 연습용 DB에서만)

PGlite는 연결이 하나라 두 트랜잭션이 실제로 겹치는 경우는 자동 시험이 못 한다(자동 시험은 두 결제를 토스 승인까지 붙잡았다가 함께 풀어, DB가 순서대로 받았을 때 둘째를 거절·환불하는 것까지 본다). 연습용 DB(016 적용, Standard 활성 구독이 있는 테스트 사용자, 그 구독을 기준으로 한 업그레이드 주문 두 개)에 `psql` 창 두 개로: 창 A `BEGIN; SELECT … record_confirmed_payment(uid, 'order_a', 'key_a', 'pro', <금액>, 30);`(커밋하지 않음) → 창 B 같은 호출을 `order_b`로 — **창 A가 끝날 때까지 멈춰 있어야 한다** → 창 A `COMMIT;` → 창 B는 `ERROR: … BS017`. 끝나면 테스트 행을 지운다.

## 🔄 롤백 (필요시)

마이그레이션을 되돌려야 하는 경우:

```sql
-- 테이블 삭제 (순서 중요 - 외래키 때문에)
DROP TABLE IF EXISTS messages CASCADE;
DROP TABLE IF EXISTS recordings CASCADE;
DROP TABLE IF EXISTS comments CASCADE;
DROP TABLE IF EXISTS marketplace CASCADE;
DROP TABLE IF EXISTS posts CASCADE;

-- RLS 정책은 테이블과 함께 자동 삭제됨
```

## 📊 생성되는 테이블 목록

1. **posts** - 커뮤니티 게시글
2. **comments** - 게시글 댓글
3. **marketplace** - 중고장터 상품
4. **recordings** - 녹음 파일
5. **messages** - 1:1 채팅 메시지

## 🔐 보안 정책 (RLS)

모든 테이블에 Row Level Security가 적용됩니다:

- **읽기**: 대부분 공개 (messages, recordings 제외)
- **쓰기**: 인증된 사용자만
- **수정/삭제**: 작성자/소유자만

## ⚠️ 주의사항

- 마이그레이션은 번호 순서대로 실행해야 합니다 (001 → 002 → … → 012 → 013). 010 이후는 각 절의 운영 절차(사람 승인)를 따른다
- 이미 실행된 마이그레이션을 다시 실행해도 안전합니다 (IF NOT EXISTS 사용)
- 프로덕션 환경에서는 백업 후 실행하세요

## ✅ 완료 체크리스트

- [ ] 001_create_tables.sql 실행
- [ ] 002_setup_rls.sql 실행
- [ ] 테이블 생성 확인
- [ ] RLS 정책 확인
- [ ] Realtime 활성화 확인
- [ ] 013_room_capacity_check.sql 실행 (사람 승인, 위 "013" 절)
- [ ] 015_single_active_subscription.sql 실행 (사람 승인, 위 "015" 절)
- [ ] 016_plan_change_rules.sql 실행 (사람 승인, 위 "016" 절)

---

## 010 운영 실행 절차 (`010_post_likes_count.sql`, P3-3c)

`posts.likes_count` / `comments_count`를 DB 트리거로 집계한다. `post_likes`는 001~009 밖(대시보드)에서 만든 테이블이라 운영 스키마를 먼저 확인한다.

### 배포 순서
1. **010 실행** (아래 절차)
2. 그 다음에 P3-3c 이후 클라이언트(web 배포 / 데스크톱 릴리스)를 낸다.
   - 새 클라이언트는 `posts.likes_count`를 UPDATE하지 않으므로, 010 없이 내면 재조회 시 좋아요 수가 갱신되지 않는다(작성자 본인 좋아요 포함).
   - 010 적용 후 구버전 클라이언트는 안전하다: 비작성자 UPDATE는 0행(기존 동작), 작성자 UPDATE의 집계 컬럼은 무시된다.

### 실행 전 점검
```sql
-- 1) 기존 사용자 트리거 (집계 트리거가 있으면 이중 집계 → 010이 RAISE EXCEPTION으로 중단한다)
SELECT tgrelid::regclass, tgname, tgfoid::regproc
FROM pg_trigger
WHERE tgrelid IN (to_regclass('public.post_likes'), to_regclass('public.comments'), to_regclass('public.posts'))
  AND NOT tgisinternal;
-- 허용: update_comments_updated_at, update_posts_updated_at (001). 재실행이면 post_likes_sync_count,
--       comments_sync_count, posts_guard_counters 도 보인다. 그 외 post_likes/comments 트리거는
--       내용(tgfoid 함수)을 확인해 집계 트리거면 DROP TRIGGER, 무관하면 010 가드의 허용 목록에 추가.

-- 2) post_likes 실제 구조·정책 (결과를 PR/백로그에 기록)
SELECT column_name, data_type, is_nullable FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'post_likes' ORDER BY ordinal_position;
SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'post_likes';
SELECT policyname, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = 'post_likes';

-- 3) 중복 좋아요 (있으면 010이 하나만 남기고 지운다)
SELECT post_id, user_id, COUNT(*) FROM public.post_likes GROUP BY 1, 2 HAVING COUNT(*) > 1;
```

### 실행
1. 백업(대시보드 Database → Backups 또는 `pg_dump`) 확인
2. SQL Editor(`postgres` 역할)에서 `010_post_likes_count.sql` 전체 실행. 한 트랜잭션이며 잠금을 5초 안에 못 잡으면 롤백된다 — 트래픽이 적을 때 다시 실행.

### 실행 후 확인
```sql
-- 집계가 실제 행 수와 같은지 (0행이어야 정상)
SELECT p.id, p.likes_count, l.n AS likes, p.comments_count, c.n AS comments
FROM public.posts p
CROSS JOIN LATERAL (SELECT COUNT(*)::int AS n FROM public.post_likes WHERE post_id = p.id) l
CROSS JOIN LATERAL (SELECT COUNT(*)::int AS n FROM public.comments WHERE post_id = p.id) c  -- 답글 포함
WHERE p.likes_count IS DISTINCT FROM l.n OR p.comments_count IS DISTINCT FROM c.n;

-- 트리거·함수 설치 확인
SELECT tgrelid::regclass, tgname FROM pg_trigger
WHERE tgname IN ('post_likes_sync_count', 'comments_sync_count', 'posts_guard_counters');
SELECT proname, prosecdef, proconfig FROM pg_proc
WHERE proname IN ('post_likes_sync_count', 'comments_sync_count', 'posts_guard_counters');
```
3. **실제 경로 확인**: 작성자가 **아닌** 계정으로 앱에서 남의 글에 좋아요 1회 → 위 일치 쿼리가 여전히 0행이고 해당 글 `likes_count`가 +1인지 확인. 취소 후 −1, 댓글 작성/삭제도 같은 방식으로 확인.
   (트리거 함수 소유자가 posts RLS를 우회하는지는 운영에서만 확인 가능 — PGlite 테스트는 슈퍼유저로 돈다.)
4. 이 단계까지 끝난 뒤 클라이언트를 배포한다.

## 🎚️ 017: 관객 PA 믹스 저장 (P2-30)

`017_room_pa_mix.sql` — **운영 실행은 사람 승인 후**(S1 병합과 따로 — 설계 [audience-pa-design.md](../overhaul/audience-pa-design.md) 7절 결정 10). 앞선 마이그레이션에 기대지 않는다(`rooms`만 참조). 재실행 안전, 기존 행·다른 테이블을 바꾸지 않는다 — 백업 불필요.

017이 하는 일: 테이블 `public.room_pa_mix(room_id PK → rooms ON DELETE CASCADE, mix JSONB(8 KB 상한), updated_by, updated_at)` 하나. `room_secrets`(008)와 같은 모양으로 RLS를 켜고 정책을 두지 않으며 `REVOKE ALL … FROM PUBLIC, anon, authenticated` + `GRANT ALL … TO service_role` — 서버만 읽고 쓴다. `rooms`에 열을 더하지 않는 이유는 `rooms`가 클라이언트가 읽는 테이블이라서다(권한 없는 사람에게 PA 값이 보이면 안 된다).

| 조합 | 동작 |
|---|---|
| 새 서버 + 017 전 DB | 서버는 뜬다. PA는 메모리로만 동작(방이 비거나 서버가 재시작하면 기본값). "테이블 없음"(`42P01`·`PGRST205`)을 코드로 구분해 **저장만** 끄고 로그 한 줄을 남긴다. 10분마다 다시 확인해 테이블이 생기면 그 뒤 새로 올리는 방부터 저장한다(재배포 불필요) |
| 옛 서버 + 017 뒤 DB | 무해하다. 새 테이블 하나뿐이고 `rooms`·기존 함수·정책에 손대지 않는다. 옛 서버는 그 테이블을 읽지 않는다 |
| 순서 | 서버 배포와 017 실행은 어느 쪽이 먼저여도 된다. 017을 먼저 해 두면 배포 직후부터 저장된다 |

`server/test/migration-017.test.ts`가 PGlite에서 실행해 RLS 켜짐·정책 0개, PUBLIC·anon·authenticated 권한 없음(Supabase식 기본 권한을 흉내 낸 상태에서), service_role 읽기·쓰기, 8 KB 상한, 방 삭제 연쇄, 재실행, 되돌린 뒤 다시 실행을 확인한다. 서버 쪽 "테이블 없음" 동작은 `server/test/pa-mix.test.ts` "a missing table (before migration 017)…".

### 017 실행 체크리스트

1. [ ] 사용자 승인을 받았는지(코드 병합과 따로).
2. [ ] `017_room_pa_mix.sql` 파일 전체 실행.
3. [ ] 확인:
   ```sql
   SELECT relrowsecurity FROM pg_class WHERE oid = 'public.room_pa_mix'::regclass;                         -- true
   SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND tablename = 'room_pa_mix';            -- 0
   SELECT has_table_privilege('anon', 'public.room_pa_mix', 'SELECT')          AS anon_select,            -- false
          has_table_privilege('authenticated', 'public.room_pa_mix', 'SELECT') AS auth_select,            -- false
          has_table_privilege('service_role', 'public.room_pa_mix', 'INSERT')  AS service_insert;         -- true
   ```
4. [ ] 새 서버가 떠 있으면: 방장이 PA 값을 바꾸고 2초 뒤 `SELECT room_id, updated_at FROM public.room_pa_mix;`에 행이 생기는지(서버가 "테이블 없음"을 본 뒤라면 최대 10분 뒤 새로 들어간 방부터).

### 017 되돌리기

`DROP TABLE IF EXISTS public.room_pa_mix;` 하나. 다른 객체가 이 테이블을 참조하지 않는다(함수·뷰·정책·트리거 없음). 잃는 것은 저장된 PA 설정뿐이고(전원 기본값으로 돌아감) 새 서버는 "테이블 없음"으로 메모리 동작을 이어 간다. 되돌린 뒤 파일을 다시 실행해도 된다. 방을 지우면 `ON DELETE CASCADE`로 그 방의 행도 지워진다.
