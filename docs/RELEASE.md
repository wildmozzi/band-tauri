# 데스크톱 릴리스 · 자동 업데이트 (P2-1)

> 서버 배포(`main` push = fly 자동 배포)는 아래 **4절 "합주 중 배포 금지"** 체크리스트를 먼저 본다. DB 운영 컷오버 순서는 [DEPLOY-CUTOVER.md](DEPLOY-CUTOVER.md).

Windows 우선. 설치본은 NSIS(`Band_<버전>_x64-setup.exe`), 자동 업데이트는 `tauri-plugin-updater` v2.

## 구성 요약

| 항목 | 위치 |
|---|---|
| 앱 버전(단일 출처) | `client/src-tauri/tauri.conf.json` `version` — `scripts/bump-version.mjs`로 `Cargo.toml`/`Cargo.lock`/`client/package.json`/`package-lock.json` 동기화 |
| 업데이터 엔드포인트 | `https://github.com/wildmozzi/band-tauri/releases/latest/download/latest.json` (`tauri.conf.json` `plugins.updater.endpoints`) |
| 업데이터 공개키 | `tauri.conf.json` `plugins.updater.pubkey` (minisign) |
| 업데이터 개인키 | **리포 밖**: 생성자 PC `%USERPROFILE%\.tauri\band-updater.key` (+ 비밀번호 `band-updater.key.password`) → GitHub Secrets |
| 릴리스 워크플로 | `.github/workflows/release.yml` (`v*` 태그 push → draft 릴리스) |
| 앱 동작 | `client/src/native/updater.ts`(본체, 데스크톱에서만 지연 로드)·`updaterGate.ts`(첫 화면용 입구 — 방 참여 여부 보관), `client/src/features/settings/UpdateNotice.tsx`(배너, 앱 루트는 `UpdateNoticeGate.tsx`)·`UpdateSettingsSection.tsx`(설정 화면) |

### 앱 동작
- 앱 시작 시 조용히 확인(오프라인·실패면 아무것도 띄우지 않음). 새 버전이 있으면 하단 배너 "지금 업데이트 / 나중에".
- 설정 → 오디오 설정 화면 아래 **앱 업데이트** 섹션의 "업데이트 확인" 버튼으로 수동 확인.
- **연주 중에는 설치하지 않고 알림만** 한다. 연주 중 = 엔진 동작 중(`engine_stats().running`, 테스트 모니터 포함) **또는 방 참여 중**(엔진 시작 전 대기 포함). 방을 나가면 보류된 업데이트를 다시 알린다("나중에"로 닫았어도).
- 다운로드와 설치를 나눈다: `download()` → 연주 여부 **재확인** → `install()`. 다운로드 중에 연주를 시작하면 받은 패키지는 그대로 두고 보류하며, 나중에 다시 받지 않고 바로 설치한다. Windows의 `install()`은 NSIS를 띄우고 즉시 앱을 종료한다.
- 설치는 NSIS `passive` 모드(진행 표시만, 질문 없음). 설치 프로그램이 앱을 종료하고 설치 후 다시 실행한다.
- 다운로드한 설치본은 공개키로 서명을 검증한다. 서명이 맞지 않으면 설치하지 않는다.

## 1. 최초 1회: 시크릿 등록 (코디네이터/관리자)

GitHub → Settings → Secrets and variables → Actions.

**Secrets**

| 이름 | 값 |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | `%USERPROFILE%\.tauri\band-updater.key` 파일 **내용 전체** |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | `%USERPROFILE%\.tauri\band-updater.key.password` 파일 내용 |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon key (variables에 둬도 됨 — 공개 키) |
| `WINDOWS_CERTIFICATE` | (P2-2, 인증서 확보 후) `.pfx`를 base64 인코딩한 문자열 |
| `WINDOWS_CERTIFICATE_PASSWORD` | (P2-2) `.pfx` 비밀번호 |

**Variables** (secrets에 같은 이름이 있으면 variables가 우선)
`VITE_SIGNALING_URL`, `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_TOSS_PAYMENTS_CLIENT_KEY`, (선택) `WINDOWS_TIMESTAMP_URL`(기본 `http://timestamp.digicert.com`).

gh CLI로 등록하는 예 (PowerShell, 키 생성 PC에서):

```powershell
gh secret set TAURI_SIGNING_PRIVATE_KEY --body (Get-Content -Raw "$env:USERPROFILE\.tauri\band-updater.key")
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --body (Get-Content -Raw "$env:USERPROFILE\.tauri\band-updater.key.password")
gh variable set VITE_SIGNALING_URL --body "wss://<서버>"
# ... 나머지 VITE_* 동일
```

등록 후 개인키·비밀번호 파일은 **안전한 곳(비밀번호 관리자 등)에 백업**한다. 잃어버리면 기존 설치본은 더 이상 업데이트를 받을 수 없다(새 키로 바꾸면 사용자가 설치본을 수동으로 다시 받아야 함).

### 키를 새로 만들어야 할 때
```powershell
cd client
npx tauri signer generate --ci -p "<비밀번호>" -w "$env:USERPROFILE\.tauri\band-updater.key"
```
출력된 공개키(`band-updater.key.pub` 내용)를 `tauri.conf.json` `plugins.updater.pubkey`에 넣고 커밋한다. **개인키(`band-updater.key`)는 절대 커밋하지 않는다.**

## 2. 릴리스 절차

```powershell
node scripts/bump-version.mjs 0.2.0      # 또는 patch | minor | major
git commit -am "chore: v0.2.0"
# PR → develop → main 병합 (사람 승인) 후 main에서:
git tag v0.2.0
git push origin v0.2.0
```

1. 워크플로가 태그와 앱 버전이 같은지 먼저 확인한다(`bump-version.mjs --check`). 다르면 실패.
   이어서 필수 값(`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `VITE_SIGNALING_URL`(wss://), `VITE_API_URL`·`VITE_SUPABASE_URL`(https://), `VITE_SUPABASE_ANON_KEY`, `VITE_TOSS_PAYMENTS_CLIENT_KEY`)이 비었거나 `auto`면 실패한다. 값이 빠진 채 서명된 릴리스가 Publish되면 자동 업데이트로 고장 난 앱이 전 사용자에게 퍼지기 때문이다.
2. windows-latest에서 NSIS 설치본 + `.sig` + `latest.json`을 만들어 **draft 릴리스**에 올린다.
3. 사람이 draft를 내려받아 설치·실행 확인 후 **Publish**. Publish 전에는 `releases/latest`가 이전 버전을 가리키므로 기존 사용자에게 업데이트가 뜨지 않는다.
4. prerelease로 Publish 하면 `latest`에 잡히지 않는다 — 베타 채널이 필요하면 엔드포인트를 따로 둔다(미구현).

### 버전 스크립트 테스트
`node --test scripts/` — semver 증가(프리릴리스 포함), Cargo.toml/Cargo.lock 정규식.

### 로컬 빌드
```powershell
cd client
$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw "$env:USERPROFILE\.tauri\band-updater.key"
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = Get-Content -Raw "$env:USERPROFILE\.tauri\band-updater.key.password"
npm run tauri build
```
`createUpdaterArtifacts: true`라서 서명 키 env가 없으면 빌드 마지막 단계에서 실패한다. 업데이트 산출물 없이 설치본만 필요하면 `npm run tauri build -- --config '{\"bundle\":{\"createUpdaterArtifacts\":false}}'`.

ASIO 포함 설치본은 같은 env에서 `npm run tauri:build:asio`(= `tauri build --features asio`, LLVM과 ASIO SDK 필요 — README "요구 사항"). GitHub 릴리스 빌드에는 ASIO가 없어서, 로컬 ASIO 설치본은 더 높은 버전의 릴리스가 나오면 자동 업데이트로 ASIO 없는 빌드가 된다. ASIO가 든 설치본을 배포하려면 Steinberg 라이선스 계약이 먼저다(P1-12).

산출물: `client/src-tauri/target/release/bundle/nsis/Band_<버전>_x64-setup.exe` (+ `.sig`).

로컬 측정 (2026-11-10, v0.1.0, WASAPI 빌드, Authenticode 서명 없음):
- `Band_0.1.0_x64-setup.exe`: **3,011,948 B (≈2.9 MB)** + `.sig` 412 B
- 설치되는 `band.exe`: 7,393,280 B (≈7.1 MB, LTO·`opt-level="s"`·strip)
- 업데이터 서명(`.sig`) 생성 확인. 설치·실행·업데이트 적용은 [사람] 검증 대상.

## 변경 금지 / 주의
- **NSIS `installMode: currentUser`를 바꾸지 않는다.** 바꾸면 설치 경로가 달라져 기존 설치본의 업데이트가 깨진다.
- `@tauri-apps/cli`(npm)와 `tauri` 크레이트는 major.minor를 맞춘다(현재 2.12). 번들러·업데이터 아티팩트는 CLI가 만든다.
- 릴리스 워크플로의 서드파티 액션은 commit SHA로 고정되어 있다. 올릴 때는 SHA를 확인해서 바꾼다.
- Authenticode `.pfx`·비밀번호는 "인증서 가져오기" 단계의 env에만 들어간다(`npm ci`·빌드 스크립트에는 노출되지 않음). 단, 가져온 인증서는 러너의 사용자 인증서 저장소에 남아 이후 서명 단계(signtool)가 쓴다.

## 3. 코드 서명(Authenticode)과 SmartScreen — P2-2 [사람]

현재 **인증서가 없어 설치본이 서명되지 않는다.** 워크플로는 `WINDOWS_CERTIFICATE` 시크릿이 있을 때만 인증서를 가져와 `certificateThumbprint`로 서명하고, 없으면 경고만 남기고 서명 없이 빌드한다.

서명 없는 설치본에서 사용자가 보는 것:
- **Microsoft Defender SmartScreen**: "Windows의 PC 보호" 창. **추가 정보 → 실행**을 눌러야 설치된다.
- **스마트 앱 컨트롤(Windows 11, 켜져 있는 경우)**: 서명 없는/평판 없는 앱을 **차단하고 우회 버튼이 없다.** 사용자는 설정 → 개인 정보 및 보안 → Windows 보안 → 앱 및 브라우저 컨트롤 → 스마트 앱 컨트롤을 끄는 수밖에 없다(한 번 끄면 Windows 재설치 전까지 다시 켤 수 없음). 사용자에게 끄라고 안내하지 말고, 서명된 설치본을 배포하는 것이 해결책이다.
- 브라우저 다운로드 경고("일반적으로 다운로드되지 않는 파일").
- 자동 업데이트 자체는 minisign 서명으로 검증하므로 Authenticode와 무관하게 동작한다. 단, 업데이트로 받은 설치본도 스마트 앱 컨트롤에는 같은 규칙이 적용된다.

인증서 확보 후 할 일 (P2-2):
1. OV/EV 코드 서명 인증서 또는 Azure Trusted Signing 계정 확보(유료 — 사람 결정).
2. `.pfx`를 base64로: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx")) | Set-Clipboard` → `WINDOWS_CERTIFICATE` 시크릿, 비밀번호는 `WINDOWS_CERTIFICATE_PASSWORD`.
3. 태그 릴리스 후 설치본 속성 → 디지털 서명 탭에서 서명·타임스탬프 확인.
4. EV가 아니면 SmartScreen 평판은 다운로드가 쌓여야 생긴다. 하드웨어 토큰 기반 EV/Azure Trusted Signing은 `signCommand` 방식으로 워크플로를 바꿔야 한다(현재 단계는 `.pfx` 전제).

## 4. 서버 배포 — 합주 중 배포 금지 (P1-17①)

`main`에 `server/**` 변경이 들어가면 `.github/workflows/deploy-server.yml`이 **바로 fly.io에 배포한다**(사람 승인 단계 없음).
시그널링 상태는 전부 서버 메모리라 배포(머신 재시작)는 **접속자 전원의 세션을 버린다** — 연주자는 엔진을 재시작하고(오디오 끊김),
관람자는 다시 붙는다. 재개 유예(30초)는 프로세스가 살아 있을 때만 유효하다(docs/server-architecture.md 2.4절).
그래서 **"합주 중 배포 금지"**를 운영 규칙으로 한다. 세션 저장소·clientId 재매핑(P1-17 ②③)은 실사용자가 생기면 다시 본다.

이미지는 리포 루트를 컨텍스트로 빌드해 루트 `package-lock.json`으로 `npm ci`한다(P3-26 — 의존 버전 고정, 명령은 워크플로·`server/fly.toml` 주석).
루트 lock만 바뀐 커밋은 배포를 일으키지 않는다(server 의존만 lock에서 바뀌었다면 다음 server 변경 배포 때 반영).
루트 `.dockerignore`·`deploy-server.yml`만 바뀐 커밋도 마찬가지다. **server 의존 보안 갱신을 lock으로만 고쳤다면** lock 병합 뒤 연주 인원 0을 확인하고
Actions → "Deploy Server to Fly.io" → Run workflow(브랜치 `main`)로 수동 배포한다. main이 아닌 브랜치로 실행하면 잡이 건너뛰어져 배포되지 않는다.

### 규칙
- **연주자가 1명이라도 있으면 `main`에 server 변경을 병합·push하지 않는다.** 배포 시점 = `main` push 시점이다.
- 확인할 수 없으면(스크립트 종료 코드 2) 배포하지 않는다. "모르면 하지 않는다".
- 관람자만 있으면 배포해도 되지만 그 관람자는 재연결을 겪는다. 피할 수 있으면 `--strict`로 기다린다.
- 시그널링 서버는 **1대 고정**이다(`fly scale count`를 늘리지 않는다). 확인 경로는 요청을 받은 머신 한 대의 숫자만 본다.
- `fly secrets set`·`fly deploy`·머신 재시작도 같은 규칙이다(secrets 변경도 머신을 재시작한다 — 미리 넣을 때는 `--stage`).
- 배포는 합주실에 올린 음원도 지운다(P2-38): 새 인스턴스는 시작할 때 같은 환경(`ROOM_TRACKS_ENV`)의 옛 인스턴스 객체를 지우므로, 배포가 겹치는 동안 옛 인스턴스의 방에서 곡을 새로 받는 사람은 실패한다(이미 받은 사람은 계속 재생). 운영에 `ROOM_TRACKS_ENV`나 `room-tracks` 버킷이 없어도 **서버는 뜨고 배포도 막히지 않는다** — 음원 올리기만 꺼지고(503) 시작 로그에 경고가 한 번 남으며 `GET /health`의 `backingUploads`가 `off:…`로 보인다([overhaul/storage.md](overhaul/storage.md) "합주실 음원").
- 웹(Vercel)·데스크톱 릴리스는 이 규칙과 무관하다(합주는 데스크톱 엔진 + 서버 시그널링). 단 DB 마이그레이션이 함께면 [DEPLOY-CUTOVER.md](DEPLOY-CUTOVER.md) 순서를 따른다.

### 연주 인원 확인 수단
`GET /api/ops/activity` (server/src/routes/ops.ts) — 지금 서버의 **집계 숫자만** 돌려준다(방 id·사용자 정보 없음):

```json
{ "activeRooms": 1, "performers": 2, "viewers": 3, "resuming": 0, "connections": 6, "safeToDeploy": false, "timestamp": "…" }
```

| 필드 | 뜻 |
|---|---|
| `activeRooms` | 사람이 한 명 이상 있는 방 수 |
| `performers` | 방 안의 연주자(연주 중이거나 방장) 수. 끊겨서 재개를 기다리는 사람 포함 |
| `viewers` | 방 안의 관람자 수(재개 대기 포함) |
| `resuming` | 위 둘 중 연결이 끊겨 재개 유예 중인 수 |
| `connections` | 전체 WS 연결 수(방 밖 로비 포함) |
| `safeToDeploy` | `performers === 0` |

보호: 이용 현황(언제 몇 명이 쓰는지)도 공개할 이유가 없어 **운영자 토큰**이 필요하다. 서버 환경변수 `OPS_TOKEN`(32자 이상 무작위 값)이
없거나 짧으면 경로가 꺼져 404, 토큰이 틀리면 401. `/api` 공용 rate limit을 받는다. 사용자 JWT·관리자 역할 체계가 아직 없어서 별도 비밀값으로 둔다.

**최초 1회 [사람]** (fly 설정 변경 — 사람 승인 후):
```powershell
# 32바이트 무작위 값 생성 → 비밀번호 관리자에 보관. 코드·문서·커밋에 넣지 않는다
$t = node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
fly secrets set OPS_TOKEN=$t -a band-server --stage   # --stage: 지금 재시작하지 않고 다음 배포 때 반영
```
> 주의: 이 경로는 이 PR이 `main`에 배포된 **뒤부터** 있다. 그 전(또는 OPS_TOKEN 반영 전) 배포는 아래 "확인 경로가 없을 때"로 확인한다.

### 배포 직전 체크리스트 (`main` 병합·push 직전, 매번)
1. [ ] `develop` CI 녹색, 바꾼 서버 PR의 리뷰 지적 해소
2. [ ] DB 마이그레이션이 같이 가는가? → 그렇다면 [DEPLOY-CUTOVER.md](DEPLOY-CUTOVER.md) 순서(마이그레이션이 먼저인지 나중인지)를 확인
3. [ ] fly secrets 사전 조건(예: `PUBLIC_API_URL` — 워크플로 preflight가 막는다)
3-1. [ ] **시그널링 1대 확인**: `fly machines list -a band-server` → `started` 머신이 **정확히 1대**. 2대 이상이면 `/api/ops/activity`는 로드밸런서가 고른 한 대의 숫자만 보여 주므로 "연주 중인데 0" 오판이 난다 → 배포 중단, 1대로 줄일지(`fly scale count 1`, 설정 변경) 사람이 정한다. fly는 첫 배포 때 HA용으로 2대를 만들 수 있다
4. [ ] **연주 인원 확인** — 0명이어야 다음 단계로
   ```powershell
   cd server
   $env:OPS_URL = "https://<서버 공개 주소>"      # 예: fly 앱 주소. 값은 VITE_API_URL과 같은 서버
   $env:OPS_TOKEN = "<비밀번호 관리자의 운영자 토큰>"
   npm run ops:active                              # 관람자도 끊지 않으려면: npm run ops:active -- --strict
   ```
   종료 코드 `0` 배포 가능 · `1` 연주 중(배포 금지) · `2` 확인 실패(배포 금지). 토큰은 출력되지 않는다.
   `OPS_URL`은 `https://`만 받는다(토큰이 평문으로 나가지 않게 — `http://`는 localhost·127.0.0.1만 허용). 리다이렉트는 따라가지 않고 실패(2)로 본다.
   PowerShell 기록에 남기 싫으면 PowerShell 7에서 `$env:OPS_TOKEN = Read-Host -MaskInput` 으로 넣는다.
5. [ ] 0이면 **바로**(몇 분 안에) `main` 병합·push. 시간이 지났으면 4를 다시 한다
6. [ ] GitHub Actions "Deploy Server to Fly.io" 성공 확인, `GET /health` 200, `npm run ops:active`가 다시 응답하는지(배포 직후 0)
6-1. [ ] **배포 뒤 `npm run smoke:prod`**(리포 루트, 종료 코드 0이어야 함) — 읽기 전용(GET/HEAD/OPTIONS, 토큰 없음) 운영 점검: `/health`, `/api/ops/activity` 비공개(401), CORS(웹 오리진 허용·임의 오리진 거부), 웹 HTML·깊은 경로 no-cache·엔트리 JS immutable·없는 자산 404, 공개 `/api/payment/plans` 형태·민감 필드 없음, 인증 필요 경로 401. 요청당 10초·전체 90초 상한(`--timeout`/`--deadline`). 주소는 `--web`/`--server` 또는 `SMOKE_WEB_URL`/`SMOKE_SERVER_URL`(기본 indigomuse.art, band-server.fly.dev). 웹(Vercel)만 배포했을 때도 돌린다. 외부 의존이라 CI에서는 판정 단위 시험(`scripts/smoke-prod.test.mjs`)만 돈다
7. [ ] (선택) 데스크톱 앱으로 방 하나 만들어 입장·연주 시작까지 확인

### 확인 경로가 없을 때 (이 기능이 운영에 배포되기 전, OPS_TOKEN 미설정)
- 서버가 방 참가자 수를 DB에 쓴다(`rooms.current_participants`, 관람 포함 — 연주자/관람자 구분 없음). Supabase SQL Editor에서:
  ```sql
  SELECT count(*) AS active_rooms, coalesce(sum(current_participants), 0) AS people
    FROM public.rooms WHERE current_participants > 0;
  ```
  0행/0명이 아니면 배포하지 않는다. 이 값은 DB 쓰기 실패 시 어긋날 수 있으니 `fly logs -a band-server`의 최근 `[JOIN]`/`[LEAVE]`·`[CONNECT]` 줄도 함께 본다.
- 둘 다 확인할 수 없으면 사용자가 적은 시간대(예: 새벽)에 배포하고, 테스트 참여자에게 미리 알린다.
