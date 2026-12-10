# Judgefight

친구와 가벼운 주제로 의견을 겨루는 두 사람용 웹 게임입니다. 새 공방은 기본 3분이며, 방장은 준비 화면에서 1~5분으로 조정할 수 있습니다. 양쪽이 첫 의견을 보내면 설정한 시간만큼 공방을 진행합니다. 보낸 문장은 각자의 저울 접시에 쌓이고, 15초 검토 뒤에는 두 사람이 같은 판결 비율과 판단 이유를 봅니다. 기본 판사, 방구석 게이머 판사, 탐정 판사는 같은 기준으로 평가하고 말투를 다르게 씁니다.

[서비스](https://judgefight.keyda.site) · [참가자 안내](DOCS/ai-judge/participant-guide.md) · [참가자 안내 PDF](DOCS/ai-judge/participant-guide.pdf) · [공개 인계서](DOCS/ai-judge/public-handoff.md) · [인계서 PDF](DOCS/ai-judge/public-handoff.pdf)

## 로컬에서 실행

Node.js 22.23.5 이상인 22.x, PostgreSQL 18, OpenSSL이 필요합니다. PostgreSQL은 개발 전용으로 준비하세요. 예시는 이미 연결 가능한 개발 DB를 사용합니다. PowerShell에서 실행합니다.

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

- `npm test`는 Node.js 테스트를 실행합니다. PostgreSQL 통합 테스트를 포함하려면 `AI_JUDGE_TEST_DATABASE_URL`에 폐기 가능한 테스트 DB를 지정합니다.
- `npm run test:browser:public`은 Playwright와 Chromium으로 공방, 판결, 공개·철회 흐름을 확인합니다. `AI_JUDGE_PLAYWRIGHT_PATH`와 `AI_JUDGE_BROWSER_PATH`로 설치 위치를 지정할 수 있습니다.
- 저장소 루트에서 `docker build -f scripts/staging/docker/Dockerfile -t ai-judge:local .`을 실행하여 서비스 이미지를 만들 수 있습니다. Docker 예시의 `judgefight.example.invalid`는 자신의 도메인으로 바꿔야 합니다.
- 실제 OpenAI 호출에는 별도로 설정한 프로젝트와 워커 전용 자격 증명이 필요합니다. 요청을 보내기 전에는 프로젝트 권한과 지출 한도를 확인하세요. 서비스 소스와 예시 설정은 로컬 검수와 공개 저장소용으로 제공됩니다.
