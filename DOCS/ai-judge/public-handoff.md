# Judgefight 개발 인계서

배포 전 개발본 · 2026-12-28 · 로그인과 공방 목록 · DB 025

[저장소와 실행 예시](../../README.md) · [참가자 안내](participant-guide.md) · [기획안](membership-plan.md) · [개발·검증 기록](membership-development.md)

## 어떤 상태에서 시작하나요?

두 사람이 가벼운 주제로 겨루는 웹 게임이다. 기존 공개방 버전 c8c16db에서는 로그인 없이 참여한다. 방장이 1~5분 중 시간을 고르며 기본값은 3분이다. 양쪽 첫 의견이 모두 접수되면 시간이 흐른다. 15초 검토 뒤 두 참가자는 같은 판결 비율과 이유를 확인한다. 기본·게이머·탐정 판사는 평가 기준을 공유하고 말투만 바꾼다.

홈에서는 방을 만들고 /rooms에서 검색·필터·정렬한다. 회원 모드는 Google 로그인과 선택형 이메일 인증을 지원하며 로컬 기본값은 비회원 모드다. 신규 무료권은 1장으로 시작해 자정마다 1장씩 최대 3장까지 쌓인다. 양쪽 첫 의견이 모이면 각자 무료권부터 사용한다. 쿠폰으로 받은 추가 참여권은 다음 날에도 남고 회원 탈퇴 시 소멸한다.

## 소스에서 먼저 볼 곳

| 경로 | 역할 |
| --- | --- |
| `public/members/`, `public/design/members.css` | 로비, 회원·쿠폰 화면, 관리자 페이지 |
| `public/debate/`, `public/verdict/` | 저울, 핵심 근거 연출, 판결과 공개 |
| `src/server/public-api/` | accounts.js와 email-auth.js에서 인증, wallet.js에서 쿠폰과 참여권, asset-cache.js에서 정적 파일 버전 관리 |
| `src/server/store/postgres/migrations/` | 020 계정, 021 참여권, 022 회원 공방, 023 탈퇴, 024 이메일 인증, 025 무료권 누적 |
| `scripts/preview/`, `src/server/public-worker.js` | DB 준비, 웹과 평가 워커 실행 |
| `tests/browser/`, `tests/preparation/` | 실제 브라우저 조작과 회원 정책 검증 |

[화면 20장](screens/README.md)에서 이전 배포 화면을 확인하고 [디자인 자료](design/README.md)에서 원화와 이전 시안을 볼 수 있다.

## 첫 로컬 실행

1. Node.js 22.23.5 이상인 22.x, PostgreSQL 18, PowerShell 7과 OpenSSL을 준비한다. 로컬 HTTPS 인증서 생성에 pwsh 명령이 필요하다.
2. 저장소 루트에서 npm ci를 실행한다. [README](../../README.md)의 개발 DB 연결 예시를 따라 npm run db:migrate:preview를 실행한다.
3. 웹과 워커에 같은 개발 DB를 지정하고 평가 모드를 fixture로 둔다. 터미널 두 개에서 각각 npm run dev:public과 npm run worker:public을 실행한다.
4. 웹이 출력한 HTTPS 주소를 서로 다른 브라우저 프로필에서 연다. 공개방을 만들고 목록에서 입장해 양쪽이 첫 의견을 보낸 뒤 타이머와 공통 판결을 확인한다.

## 실계정 없이 회원 기능 시험하기

개발 DB와 분리된 일회용 PostgreSQL 인스턴스를 준비한다. 테스트 계정에는 시험용 스키마와 역할을 만들 권한이 필요하다. AI_JUDGE_TEST_DATABASE_URL에 테스트 연결 문자열을 설정한다. 이 값이 없으면 일부 통합 시험을 건너뛴다.

```powershell
npm install --no-save --package-lock=false playwright
npx playwright install chromium
$env:AI_JUDGE_EVIDENCE_DIR = Join-Path (Get-Location) '.local/test-output'
New-Item -ItemType Directory -Force $env:AI_JUDGE_EVIDENCE_DIR
npm test
npm run test:browser:members
npm run test:browser:lobby
node tests/browser/public-rooms.mjs
npm run test:browser:public
```

기존 설치를 사용하려면 AI_JUDGE_PLAYWRIGHT_PATH에 패키지 디렉터리, AI_JUDGE_BROWSER_PATH에 브라우저 실행 파일, AI_JUDGE_TEST_OPENSSL에 OpenSSL 실행 파일의 절대 경로를 지정한다. 개발본의 서버 시험 99건과 로비·회원 브라우저 시나리오를 통과했다. 외부 인증과 판결은 합성 응답으로 확인했다.

## 회원 모드 전환 전 확인할 일

1. 격리 환경에서 025까지 적용하고 웹, 워커, 보관 작업의 DB 권한과 Docker 이미지를 확인한다. 기존 공방은 먼저 마치고 대기방은 다시 만든다.
2. 웹에 AI_JUDGE_MEMBERSHIP=1과 AI_JUDGE_PUBLIC_ORIGIN을 설정한다. 같은 HTTPS 주소 뒤에 /api/v2/auth/callback을 붙여 Google 웹 클라이언트의 리디렉션 URI로 등록한다. 클라이언트 ID와 비밀값은 웹의 비밀 설정에만 둔다.
3. 실제 로그인 후 계정 식별자를 확인해 AI_JUDGE_ADMIN_GOOGLE_SUBS에 등록한다. /admin에서 쿠폰 발급과 등록, 권한 분리를 확인한다. 신고 관리는 별도 운영자 인증을 유지한다.
4. 프록시 설정 생성에 --membership을 적용한다. 실제 HTTPS 로그인, 취소 후 복귀, 재접속과 접근 제어를 확인한다. OpenAI 키는 워커에만 두고 실제 판결을 검증한다.
5. [회원 운영 문서](membership-development.md)의 이메일 발송 설정과 보관 권한을 확인하고 탈퇴·재가입 및 당일 참여권 시험을 실행한다. 복구 시 탈퇴한 회원 정보를 복원하지 않도록 대조한다.
