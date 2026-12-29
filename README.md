# Judgefight

친구와 가벼운 주제로 의견을 겨루는 두 사람용 웹 게임입니다. 새 공방은 기본 3분이며, 방장은 준비 화면에서 1~5분으로 조정할 수 있습니다. 양쪽이 첫 의견을 보내면 설정한 시간만큼 공방을 진행합니다. 보낸 문장은 각자의 저울 접시에 쌓이고, 15초 검토 뒤에는 두 사람이 같은 판결 비율과 판단 이유를 봅니다. 기본 판사, 방구석 게이머 판사, 탐정 판사는 같은 기준으로 평가하고 말투를 다르게 씁니다.

AI는 근거, 주제와의 연결, 반박을 각각 0~4점으로 평가합니다. 한 단계 차이가 날 때마다 50대50에서 각각 10, 6, 4점씩 비율이 움직입니다. 같은 주장을 반복해도 가산점은 없습니다. 점수가 같으면 동률이며 최대 비율은 90대10입니다.

친구가 어떤 행동을 했는지, 내가 무엇을 느꼈는지, 친구에게 어떤 의도가 있었는지 구분합니다. 핵심 사실이나 의도에 대해 서로 다른 말만 있고 확인할 수 없다면 두 설명의 설득력을 비교해 최대 60대40으로 제한합니다. 앞선 쪽의 근거와 반박이 모두 2점 미만이면 더 좁은 55대45 한도를 유지합니다. 양쪽이 인정한 약속과 행동으로 판단할 수 있다면 감정이 섞여 있어도 기존 기준을 적용합니다.

근거 점수는 단순한 이유에 2점, 전제부터 결론까지 검산할 수 있는 정확한 계산이나 구체적인 사례에 3점을 줍니다. 양쪽이 확인한 내용이나 독립적인 기록이 핵심 전제까지 뒷받침하면 4점을 받을 수 있습니다. 숫자를 나열하거나 같은 말을 반복해도 점수는 오르지 않습니다. 필수 조건을 빼거나 계산을 틀려 결론이 성립하지 않으면 해당 계산은 근거로 인정하지 않습니다.

승자가 근거나 반박에서 뚜렷하게 앞서고 AI가 그 이유로 승자의 발언을 인용하면 두 참가자에게 **승부를 가른 한마디**가 표시됩니다. 이 발언은 공개 판결에 자동으로 복사되지 않습니다.

[서비스](https://judgefight.keyda.site) · [참가자 안내](DOCS/ai-judge/participant-guide.md) · [참가자 안내 PDF](DOCS/ai-judge/participant-guide.pdf) · [공개 인계서](DOCS/ai-judge/public-handoff.md) · [인계서 PDF](DOCS/ai-judge/public-handoff.pdf)

## 공방 소리와 결과 카드

첫 화면은 무음입니다. 상단의 **소리 꺼짐**을 누르면 배경음악과 효과음을 따로 켜거나 음량을 조절할 수 있습니다. 설정은 현재 브라우저에 저장합니다. 공방 마지막 15초에는 음악에 타악기가 더해지고 마지막 3초의 초읽기는 효과음 설정을 따릅니다.

저울의 우세가 바뀌면 앞선 쪽 접시까지 빛이 번집니다. 판사마다 집중할 때와 판결할 때 표정과 도장이 다릅니다. 기기의 동작 줄이기 설정을 지원합니다.

판결 화면의 **결과 카드 만들기**에서 정사각형(1080×1080) 또는 스토리(1080×1920) PNG를 저장할 수 있습니다. 주제, 채팅, 닉네임과 방 주소는 카드에서 제외됩니다. 이미지를 저장해도 판결이 사이트에 공개되지는 않습니다.

## 소개 사이트

공개 서버의 `/intro/`에서 소개 사이트를 엽니다. 루트 주소는 기존 게임 로비로 연결됩니다. [소개 페이지](public/intro/index.html)는 `public/intro/` 전체를 복사해 파일로 열 수도 있습니다. 게임 입장과 개인정보 처리방침은 실제 서비스로 연결됩니다.

네 가지 공방은 예시 데이터로 진행한 판결을 재현합니다. 방문자가 한쪽을 골라도 답을 저장하거나 새 AI 요청을 보내지 않습니다. 대사와 비율은 [intro.js](public/intro/intro.js), 원화·영상·공유용 미리보기는 [media](public/intro/media)에 있습니다. 문구를 바꿀 때는 한국어 글꼴에 새 글자가 포함되는지 확인하세요. 웹폰트는 페이지에 쓰인 글자로 줄였고 [글꼴 사용 조건](public/intro/fonts/licenses.html)을 함께 제공합니다.

- `node --test tests/bootstrap/intro.public.test.js`로 소개 경로와 영상 구간 전송을 시험합니다.
- `npm run test:browser:intro`로 로컬 HTTPS 서버에서 데스크톱과 모바일 크기의 소개 사이트를 확인합니다. 아래 브라우저 테스트와 같은 Playwright 설정을 사용하며, H.264를 재생할 수 있는 브라우저가 필요합니다.

## 개발을 이어받을 때

[개발 인계서](DOCS/ai-judge/public-handoff.md)에서 실행 순서와 검증 범위를 먼저 확인하세요. Google 로그인과 선택형 이메일 로그인을 지원합니다. 로컬 기본 설정에서는 회원 기능이 꺼져 있으며, 회원 화면 시험에는 모의 로그인과 합성 판결을 사용합니다.

| 자료 | 내용 |
| --- | --- |
| [회원제 기획안](DOCS/ai-judge/membership-plan.md) · [PDF](DOCS/ai-judge/membership-plan.pdf) | 초기 기획과 관리자 정책. 현재 참여권 정책은 아래 회원 로비 안내 참고 |
| [개발·검증 기록](DOCS/ai-judge/membership-development.md) · [PDF](DOCS/ai-judge/membership-development.pdf) | 구현 결과, 시험 범위와 미검증 항목 |
| [화면 20장](DOCS/ai-judge/screens/README.md) · [디자인 원본](DOCS/ai-judge/design/README.md) | 회원·관리자·공방 화면, 와이어프레임, 시안 5종과 판사 원화 |

## 회원 로비와 관리자

회원 모드에서 홈은 방 만들기와 최근 공방 3개를 보여 줍니다. `/rooms`에서는 주제 검색, 판사와 시간 필터, 최신순·오래 기다린 순·짧은 시간순·긴 시간순 정렬을 제공합니다. 로그인 후 목록, 초대 링크, 8자리 방 코드로 참여할 수 있습니다. 가입 시 무료 1장으로 시작해 한국 시간 자정마다 1장씩 최대 3장까지 쌓입니다. 두 명의 첫 의견이 모이면 각자 무료분부터 씁니다. 쿠폰은 코드 입력 후 **등록하기** 한 번으로 지급되며, 추가권은 무료 한도와 별도로 이월됩니다. 관리자 계정은 `/admin`에서 쿠폰과 참여권을 관리합니다.

닉네임을 눌러 **내 정보 → 회원 탈퇴**에서 계정을 삭제할 수 있습니다. 같은 Google 계정으로 바로 재가입할 수 있습니다. 무료분과 쿠폰의 중복 지급 기준은 [개인정보 처리방침](https://judgefight.keyda.site/privacy.html)에서 확인하세요.

- 회원 모드는 웹 프로세스의 `AI_JUDGE_MEMBERSHIP=1`로 활성화합니다. 025까지 마이그레이션과 역할별 권한을 적용하고 웹, 워커, 보관 작업을 함께 갱신합니다.
- [Google 인증 설정](https://developers.google.com/identity/openid-connect/openid-connect)에 웹 클라이언트를 등록합니다. `AI_JUDGE_PUBLIC_ORIGIN`은 경로와 끝 슬래시가 없는 HTTPS 주소이며, 같은 주소에 `/api/v2/auth/callback`을 붙인 전체 URL을 승인된 리디렉션 URI로 등록합니다. 웹 서버에서 Google 토큰과 사용자 정보 엔드포인트로 HTTPS 연결이 필요합니다.
- 웹 전용 비밀 설정에서 `AI_JUDGE_GOOGLE_CLIENT_ID`, `AI_JUDGE_GOOGLE_CLIENT_SECRET`을 제공합니다. Docker 예시는 별도의 `secrets/membership.env`를 읽습니다. 실제 값은 저장소에 커밋하지 않습니다. 웹에 OpenAI 키를 넘기지 않습니다. 실제 평가 모드에서는 웹과 워커에 같은 `OPENAI_PROJECT_ID`를 지정합니다.
- 이메일 로그인은 선택 사항입니다. 웹 전용 비밀 설정에 `AI_JUDGE_EMAIL_AUTH=1`, `AI_JUDGE_EMAIL_FROM`(Gmail 발신 주소), `AI_JUDGE_EMAIL_APP_PASSWORD`(발송 전용 앱 비밀번호), `AI_JUDGE_EMAIL_SECRET`(안전한 난수 32바이트 이상을 16진수로 인코딩)을 함께 설정합니다. 웹에서 Gmail SMTP 465/TLS로 연결할 수 있어야 합니다. 고정 비밀키는 주소 조회 및 중복 방지에 쓰이므로 별도로 백업합니다. 교체하면 기존 계정의 이메일 조회가 끊깁니다. 설정을 켜지 않으면 기존 Google 로그인이 유지됩니다.
- 기존 Google 사용자는 **내 정보 → 이메일 로그인 연결**에서 인증하면 같은 계정과 잔액을 사용합니다. 별도로 가입한 이메일 계정은 자동으로 합쳐지지 않습니다. 관리자 인증은 Google 전용입니다.
- 정적 파일의 URL에 릴리스별 해시를 넣습니다. 프록시 설정도 갱신해야 브라우저가 재방문 때 원화와 코드를 재사용합니다. HTML과 API는 `no-store`를 유지합니다.
- `AI_JUDGE_ADMIN_GOOGLE_SUBS`가 비어 있으면 관리자는 없습니다. 최초 로그인 후 본인의 계정 ID와 DB 기록을 대조해 해당 계정의 `sha256:<google_sub_hash>`를 관리자 허용 목록에 등록합니다. 여러 항목은 쉼표로 구분합니다. 닉네임만으로 권한을 부여하지 마세요. 기존 신고 처리는 별도 운영자 인증을 유지합니다.
- 프록시를 사용하면 기존 운영자 보호가 포함된 설정에서 `scripts/staging/ingress/render-origin-tls.py`에 `--membership`을 지정해 회원용 설정을 별도 생성합니다. 웹이 회원 모드일 때만 내부 준비 확인이 성공합니다. 리디렉션 URI와 프록시 도메인, 전달되는 Origin을 일치시키고 실제 인증·관리자·가입 취소·기존 공방 복귀를 검증한 뒤 전환합니다. 전환 전 대기방은 다시 만들고 진행 중인 방은 기존 브라우저로 먼저 마칩니다.
- `npm run test:browser:lobby`는 검색과 정렬, 캐시 전송량, 로그인 복귀, 이메일 가입·연결·복구와 3장 충전을 검증합니다. 메일은 메모리 내 수신함에서 확인합니다.
- `npm run test:browser:members`는 독립 PostgreSQL 테스트 DB와 Playwright, Chromium으로 회원 모드를 검증합니다. 외부 Google 계정과 OpenAI 과금 없이 테스트 전용 인증 응답 및 합성 판결을 사용합니다.

## 로컬에서 실행

Node.js 22.23.5 이상인 22.x, PostgreSQL 18, PowerShell 7(`pwsh`), OpenSSL이 필요합니다. PostgreSQL은 개발 전용으로 준비하세요. 예시는 이미 연결 가능한 개발 DB를 사용합니다. PowerShell에서 실행합니다.

```powershell
npm ci
$env:AI_JUDGE_MIGRATION_DATABASE_URL = 'postgresql://localhost:5432/ai_judge_dev'
npm run db:migrate:preview
```

웹과 워커를 각각 다른 터미널에서 실행합니다. 로컬 검수는 합성 결과를 생성하는 `fixture` 모드를 사용합니다.

```powershell
# 웹 터미널
$env:AI_JUDGE_WEB_DATABASE_URL = 'postgresql://localhost:5432/ai_judge_dev'
$env:AI_JUDGE_PUBLIC_EVALUATOR = 'fixture'
npm run dev:public
```

```powershell
# 워커 터미널
$env:AI_JUDGE_WORKER_DATABASE_URL = 'postgresql://localhost:5432/ai_judge_dev'
$env:AI_JUDGE_PUBLIC_EVALUATOR = 'fixture'
npm run worker:public
```

웹 터미널에 표시된 루프백 HTTPS 주소를 엽니다. 공방을 만든 다음 다른 브라우저 프로필에서 초대 링크를 열어 두 참가자로 시험할 수 있습니다. 예시 연결 문자열은 개발 DB 사용자와 인증 설정에 맞춰 바꾸세요. Bash에서는 같은 환경 변수를 `export`로 설정합니다.

## 테스트와 Docker 이미지

- `npm run test:browser:experience`는 두 참가자의 접수 상태, 작성 중인 문장과 선택 영역, 음악·효과음, 역전, 판결과 카드 저장을 검증합니다. Playwright, Chromium과 격리된 테스트 DB를 사용하며 로그인과 AI 응답은 모의 데이터로 처리합니다.

- `npm test`는 Node.js 테스트를 실행합니다. PostgreSQL 통합 테스트를 포함하려면 `AI_JUDGE_TEST_DATABASE_URL`에 폐기 가능한 테스트 DB를 지정합니다.
- `npm run test:browser:public`은 Playwright와 Chromium으로 공방, 판결, 공개·철회 흐름을 확인합니다. `AI_JUDGE_PLAYWRIGHT_PATH`와 `AI_JUDGE_BROWSER_PATH`로 설치 위치를 지정할 수 있습니다.
- 저장소 루트에서 `docker build -f scripts/staging/docker/Dockerfile -t ai-judge:local .`을 실행하여 서비스 이미지를 만들 수 있습니다. Docker 예시의 `judgefight.example.invalid`는 자신의 도메인으로 바꿔야 합니다.
- 실제 OpenAI 호출에는 별도로 설정한 프로젝트와 워커 전용 자격 증명이 필요합니다. 요청을 보내기 전에는 프로젝트 권한과 지출 한도를 확인하세요. 서비스 소스와 예시 설정은 로컬 검수와 공개 저장소용으로 제공됩니다.

## 보관 기간 점검용 SQL

개발 DB에서 psql로 실행하는 읽기 전용 집계입니다. [공개 판결 점검](scripts/staging/check-public-retention.sql)은 종료 후 720시간이 지난 공개 사건을 집계합니다. [삭제 대상 미리 보기](scripts/staging/retention-dry-run.sql)는 psql의 `-v` 옵션으로 기준 시각 `as_of`, 미시작 방의 시간 기준 `unstarted_hours`, 비공개 사건과 감사 기록의 일수 기준 `private_days`, `audit_days`를 받습니다. 두 스크립트 모두 결과를 집계한 뒤 롤백합니다.
