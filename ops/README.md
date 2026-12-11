# Windows 홈 서버 운영

프로젝트 루트에서 PowerShell 7을 사용한다. 로컬 검증 환경에는 Node.js 26.14.0, Docker Desktop의 WSL2 Linux 엔진, Docker Compose가 필요하다. 서버와 데이터베이스는 컨테이너에서 실행된다. React Native 앱과 브라우저를 닫아도 서버는 계속 동작한다. Windows 절전·종료 중에는 시세 수신과 주문이 중단된다. 재로그인 시 자동 복구하려면 Docker Desktop의 로그인 시 실행 설정을 사용한다.

## 앱 실행과 빌드

홈 서버 PC에서 Windows 앱을 실행하면 기본 주소는 [운영 모의계좌](http://127.0.0.1:18776)다. `production / paper`에 등록한 오너 비밀번호로 로그인한다. 처음이면 [키 등록](#키-등록) 순서대로 오너 비밀번호와 KIS·OpenAI(필수), DART·SEC(선택)를 홈 서버 PowerShell에서 등록한다.

Windows에서 `./ops/Stack.ps1 -Action up`을 실행하면 개발용 합성 계좌가 [운용 데스크](http://127.0.0.1:18765)에 열린다. 샘플을 보려면 Windows 앱의 홈 서버 주소를 `http://127.0.0.1:18765`로 바꾸고 **검증용 합성 계좌 열기**를 선택한다. 새 환경에서 소스를 빌드할 때는 아래 순서를 사용한다.

```powershell
npm ci
npm ci --prefix desktop
npm --prefix desktop run bundle
npm --prefix desktop run build:windows
& './desktop/windows/x64/Release/TradingDesk.exe'
```

Windows x64 앱은 Windows App SDK 1.8 런타임 및 Microsoft Visual C++ 런타임이 필요하다. 빌드에는 Visual Studio 2022 C++ 도구와 Windows SDK가 필요하다. GitHub Actions의 Windows 작업은 실행 파일, 모듈과 번들을 함께 제공한다.

웹 머리줄의 **앱 받기**와 GitHub 릴리스 [`desktop-latest`](https://github.com/juhyunk0820/kis-ai-trading/releases/tag/desktop-latest)는 `main` 빌드마다 덮어쓰는 `TradingDesk-Windows-x64.zip`을 내려받는다. 릴리스의 git 태그는 처음 만든 커밋에 머물러 있으므로, 어느 커밋의 빌드인지는 릴리스 설명에서 확인한다.

## 개발과 운영

| 계좌 데이터 | 개발 주소 | 운영 주소 |
|---|---|---|
| 합성 샘플 fixture | http://127.0.0.1:18765 | http://127.0.0.1:18775 |
| KIS 모의 paper | http://127.0.0.1:18766 | http://127.0.0.1:18776 |
| KIS 실전 live | http://127.0.0.1:18767 | http://127.0.0.1:18777 |

각 주소에는 독립된 PostgreSQL 볼륨, 소유자 암호, API 자격 파일이 있다. 소유자와 DB의 초기 암호는 첫 기동 시 자동 생성한다. 개발 샘플에는 화면을 둘러볼 수 있는 샘플 로그인이 있다. 나머지 환경은 소유자 로그인을 요구한다. 브리지 컨테이너 하나만 Windows의 루프백 주소를 게시한다. 샘플 서버의 컨테이너 네트워크는 외부 인터넷 연결을 차단한다.

```powershell
./ops/Stack.ps1 -Action up
./ops/Stack.ps1 -Action check
./ops/Stack.ps1 -Action status
```

`-Action stop`은 해당 환경만 중지하며 데이터베이스를 보존한다. 소유자 암호나 마운트된 설정을 변경한 뒤 `-Action reload`로 실행 중인 이미지에서 앱 컨테이너를 다시 만든다. 다른 기기나 Lab에서 접속할 때에는 승인된 개인 HTTPS 프록시를 해당 환경의 루프백 주소에 연결하고, 해당 앱의 소유자 암호로 로그인한다.

## 6단계 검증과 첫 모의계좌

검증 스크립트는 서버와 데스크톱 의존성 설치 후 실행한다. 서버·데스크톱 테스트, Windows용 React Native 번들, 실제 PostgreSQL 기반 엔진, 로그인 차단, 서버 재생성 후 데이터 유지, 개발·운영 DB 분리를 확인한다. 모두 통과하면 이 Windows 계정의 `%LOCALAPPDATA%\KisAiTrading\stage6-validation.json`에 결과를 남긴다.

```powershell
npm ci
npm ci --prefix desktop
./ops/Verify-Stage6.ps1
```

검증이 끝나면 아래 [키 등록](#키-등록) 순서대로 오너 비밀번호와 API 키를 등록하고 운영 모의 서버를 띄운다.

## 키 등록

모든 키는 홈 서버(Windows)의 PowerShell에서 `ops/Register-Credentials.ps1`로 등록한다. 채팅, GitHub, `.env`, 소스 파일에는 키를 넣지 않는다. 키·시크릿·비밀번호 입력은 화면에 표시되지 않는다(SEC 연락처와 OpenAI 모델 ID는 비밀이 아니라서 보이게 입력한다).

### 무엇이 필요한가

| 항목 | 필요 여부 | 받는 곳 | 입력하는 값 | 쓰는 기능 |
|---|---|---|---|---|
| `Owner` | 필수 | 직접 정한다 | 12자 이상 비밀번호, 확인 입력 | 웹·Windows 앱 오너 로그인 |
| `KIS` | 필수 | 한국투자증권 KIS Developers(https://apiportal.koreainvestment.com)에서 모의투자(또는 실전) 계좌를 신청하고 앱키를 발급 | 계좌번호 앞 8자리, 계좌 상품 코드 2자리(종합계좌는 보통 `01`), App Key, App Secret | 시세, 일봉, 잔고, 주문, 체결 대사 |
| `OpenAI` | 필수(AI 기능) | OpenAI Platform(https://platform.openai.com)의 API keys | 프로젝트에서 쓸 수 있는 모델 ID, API 키 | 장전 AI 판단, 전략 자연어 변환, AX 대화, 보고서 해설 |
| `DART` | 선택 | OpenDART(https://opendart.fss.or.kr)에서 인증키 신청 | 40자 인증키 | 공시 보드, 위험 공시 자동 매수 제외, 국내 재무 체력, 국내 회사별 공시·재무 |
| `SEC` | 선택 | 발급받는 키 없음. SEC는 자동 조회 프로그램에 이름과 연락처를 요구한다 | 프로그램 이름과 이메일(예: `KisAiTrading you@example.com`) | 구루 포트폴리오(13F), 미국 재무 체력, 미국 회사별 공시·재무 |
| `R2` | 선택(권장) | Cloudflare 대시보드 → R2에서 버킷을 만들고, **R2 API 토큰**을 그 버킷 하나에 Object Read & Write로 발급 | 계정 ID(32자), 버킷 이름, Access Key ID, Secret Access Key | 밤마다 DB 백업(30일 보관), 90일 지난 AI 호출 본문 보관 |

KIS 키가 없으면 서버 작업이 "KIS 자격 등록 대기"에서 멈추므로 DART·SEC 수집도 KIS 등록 뒤에 시작된다. 모의(`paper`)와 실전(`live`), 개발(`development`)과 운영(`production`)은 자격 파일이 따로라서 환경마다 등록한다. 기본값은 `-Deployment production -Mode paper`다.

### 순서

먼저 준비할 것:

- **PowerShell 7(`pwsh`)**: 모든 명령을 PowerShell 7 창에서 실행한다. 기본으로 깔린 Windows PowerShell 5.1에서는 `Verify-Stage6.ps1`이 `#requires` 오류로 멈춘다. 설치는 `winget install --id Microsoft.PowerShell --source winget`이고, 설치 후 시작 메뉴의 **PowerShell 7**을 열어 프로젝트 폴더로 이동한다. 지금 창의 버전은 `$PSVersionTable.PSVersion`으로 확인한다.
- **Node.js v26.14.0**: 검증 스크립트가 정확히 이 버전을 요구한다(`node -v`).
- **Docker Desktop**: 실행 중이어야 한다(WSL2 엔진).

```powershell
# 1. 처음 한 번: 6단계 검증. 이 결과가 없으면 Owner 외의 키 등록을 거부한다.
npm ci
npm ci --prefix desktop
./ops/Verify-Stage6.ps1

# 2. 운영 모의계좌에 등록 (한 줄씩 실행하고 질문에 답한다)
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider Owner
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider KIS
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider OpenAI
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider DART   # 선택
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider SEC    # 선택
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider R2     # 선택(백업)

# 3. 서버 시작(이미 실행 중이면 -Action reload) 후 상태 확인
./ops/Stack.ps1 -Action up -Deployment production -Mode paper
./ops/Stack.ps1 -Action check -Deployment production -Mode paper
```

스크립트 실행이 막히면(실행 정책) 그 PowerShell 창에서만 `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`를 실행한 뒤 다시 시도한다.

### 반영과 확인

- API 키(KIS·OpenAI·DART·SEC)는 서버가 작업 주기마다 자격 파일을 다시 읽으므로 실행 중인 서버에도 몇 초 안에 반영된다. 오너 비밀번호는 마운트된 파일이라 `./ops/Stack.ps1 -Action reload -Deployment production -Mode paper`가 필요하다.
- 운영 모의 서버(http://127.0.0.1:18776)에 오너로 로그인하면 서버 상태가 "KIS 자격 등록 대기"에서 "서버 작업 실행 중"으로 바뀐다.
- DART: 30분 안에 공시 보드에 공시가 보이고, 처음 등록하면 최근 90일을 하루 세 날짜씩 채운다. 키가 없으면 KIS 종목 마스터의 관리종목·거래정지·투자경고 표시만 위험 규칙에 쓴다.
- SEC: 구루 포트폴리오가 12시간마다 13F를 확인한다. 첫 수집은 서버 시작 직후다. SEC 등록명이 예상과 다른 투자자는 저장하지 않고 "CIK 확인 필요"로 표시한다.
- 개발용으로 `SEC_USER_AGENT` 환경 변수를 써도 된다. 둘 다 있으면 등록한 값을 쓴다.

### 바꾸기와 문제 해결

- 같은 명령을 다시 실행하면 그 항목만 바뀌고 다른 항목은 유지된다. 키가 유출됐다면 발급처에서 폐기·재발급한 뒤 새 키를 등록한다.
- 등록 파일은 OneDrive와 Git 작업 폴더 밖의 `%LOCALAPPDATA%\KisAiTrading\production\paper\data\credentials.json`에 저장한다. 디렉터리 권한은 현재 Windows 계정, SYSTEM, 로컬 관리자에게만 부여한다. 디스크의 JSON은 평문이며 보호 범위는 이 Windows 접근 권한과 디스크 보안 설정에 따른다.
- `Complete ops/Verify-Stage6.ps1 before entering any API key.`: 6단계 검증을 먼저 통과해야 한다.
- `Existing credentials do not match the selected account environment.`: 기존 파일과 `-Mode`가 다르다. 등록하려는 환경의 `-Mode`를 확인한다.
- `Another credentials update is in progress.`: 다른 창에서 등록 중이다. 끝난 뒤 다시 실행한다.
- `Invalid account format.`, `Invalid OpenDART key format.`: 계좌번호 8자리·상품 코드 2자리, OpenDART 키 40자를 확인한다.

### 외부 저장소(R2) 백업과 디스크 경보

- R2를 등록하면 매일 06:30(한국 시각) 이후 한 번, DB 전체를 한 시점 기준으로 `<모드>/backups/<날짜>/`에 올린다(표마다 5,000행씩 gzip, 마지막에 `manifest.json`). 30일 지난 백업은 서버가 지운다. 실패하면 30분 뒤 다시 시도하고 AX 알림에 "DB 백업 실패"가 뜬다. KIS 키가 없어도 돈다.
- 디스크 경보는 R2와 상관없이 10분마다 앱 데이터 폴더가 있는 디스크의 여유를 본다. 15% 아래면 주의, 5% 아래면 위험 알림이 하루 한 번 뜬다. 상태는 `/api/storage`와 AX 질문("백업 됐어?", "용량 괜찮아?")으로 본다.
- 복원은 앱을 멈추고 같은 이미지로 한 번 실행한다. 전부 한 트랜잭션이라 실패하면 아무것도 바뀌지 않는다.

```powershell
docker compose stop app gateway
docker compose run --rm --no-deps app node ops/restore-backup.mjs                                  # 백업 날짜 목록
docker compose run --rm --no-deps app node ops/restore-backup.mjs --date 2026-12-10 --confirm      # 그 날짜로 되돌림
docker compose start app gateway
```

(`docker compose` 명령은 `./ops/Stack.ps1`이 쓰는 것과 같은 프로젝트 이름·환경 변수로 실행한다.)
(백업 복원·교차 질문 평가 스크립트는 앱 이미지에 들어 있다: `.dockerignore`가 `ops/` 중 `gateway.mjs`, `restore-backup.mjs`, `eval-semantic.mjs`만 넣는다.)

### 지식 저장소(RAG)와 DB 이미지

- DB 컨테이너는 `pgvector/pgvector:0.8.7-pg17-bookworm`이다. 공식 `postgres:17-bookworm`에 pgvector만 더한 이미지라 데이터 형식과 정렬 규칙이 같아서 기존 `postgres-data` 볼륨을 그대로 쓴다. 이미지가 바뀌면 `docker compose up`이 DB 컨테이너만 새로 만든다(데이터 유지).
- 서버가 30분마다 보고서, 모델 사용이 허용된 뉴스, 공시, 매매 일지, 지난 AX 대화를 조각으로 나눠 색인한다. OpenAI 키가 있으면 조각마다 `text-embedding-3-small` 임베딩을 붙인다(한 번에 최대 512조각).
- pgvector가 없는 DB(예: 이전 이미지)에서도 앱은 그대로 돌고, 검색은 키워드(글자 두 개 묶음)만 쓴다. AX에 "지식 저장소 상태"를 물으면 의미 검색 가능 여부가 보인다.

### 외부 AI 연결 (앱 전용 MCP 서버)

- 앱 서버의 `/mcp`가 MCP(Streamable HTTP, JSON 응답, 세션 없음) 서버다. AX 총괄 AI가 쓰는 조회 도구를 그대로 내보내고, 주문·설정을 바꾸는 카드는 내보내지 않는다.
- 연결은 앱의 AX 패널 → 담당 AI 탭 → "외부 AI 연결"에서 이름을 넣고 만든다. 토큰은 그때 한 번만 보이고 서버에는 해시만 남는다. 연결마다 분당 120회, 최대 10개, "끊기"로 즉시 막는다.
- 주소는 오너 웹과 같은 tailnet 주소 뒤에 `/mcp`를 붙인다(예: `https://<tailnet 주소>:9444/mcp`). tailnet 밖(claude.ai 웹 커넥터, OpenAI 호스티드 MCP)에서는 닿지 않는다.
- 예: `claude mcp add --transport http kis https://<tailnet 주소>:9444/mcp --header "Authorization: Bearer <토큰>"`
- 호출은 AI 기록(트레이스 이름 `mcp`, 연결 이름)과 알림(하루 한 번 "외부 AI 연결")에 남는다.
- 도구 외에 자료(앱 데이터 지도 `kis://schema/entities`, 기록 한 건 `kis://entity/{ref}`)와 프롬프트 6개(주문 경위 추적 등)를 준다. 외부 AI에게는 "kis://schema/entities를 먼저 읽어"라고 시작하면 좋다. [앱 데이터 이해 계층](../docs/semantic-layer.md)

### 교차 질문 평가 (앱 데이터 이해 계층)

여러 표에 걸친 질문 30개(`eval/semantic-questions.json`)를 AX 총괄 AI와 같은 도구·규칙으로 물어, 기대한 도구를 불렀는지와 도구 호출·모델 왕복·토큰·시간을 잰다. 카드는 만들지 않고 조회만 한다. 질문마다 모델을 최대 6번 부르므로 30문항이면 OpenAI 비용이 든다.

```powershell
docker compose exec app node ops/eval-semantic.mjs                  # 지금 구조
docker compose exec app node ops/eval-semantic.mjs --baseline       # 합성 도구·ref 없이(이전 구조)
docker compose exec app node ops/eval-semantic.mjs --only Q01,Q08   # 몇 문항만
```

결과는 앱 데이터 폴더의 `eval/semantic-<날짜>-<now|baseline>.json`에 저장되고 요약(적중률, 평균 도구 호출, 평균 토큰)이 출력된다. 두 결과의 요약을 나란히 보면 이해 계층이 도구 호출과 토큰을 얼마나 줄였는지 알 수 있다.

### 실전 계좌

실전 전환 시 같은 등록 명령의 `-Mode`를 `live`로 지정해 실전 계좌를 별도로 연결한다. 실제 주문 승인은 앱의 실전 활성화와 주문 검토 절차를 따른다. 키 등록이나 서버 재배포는 승인 상태를 새로 켜지 않는다.

## GitHub Actions와 홈 서버 반영

### Lab 보고서·공개 운용 데스크 연결

홈 서버에서 `./ops/Initialize-LabReportReader.ps1`을 실행하면 운영 모의계좌 보고서 조회용 키를 한 번 생성한다. 다시 실행해도 같은 키를 유지한다. 파일 위치는 `%LOCALAPPDATA%\KisAiTrading\production\paper\data\lab-report-token`이다. Lab 배포에서는 해당 파일 하나를 웹 컨테이너의 `/run/secrets/kis_report_reader`에 읽기 전용으로 연결한다. 토큰 값은 Compose 환경 변수나 브라우저에 전달하지 않는다.

Lab은 오너 로그인 뒤 서버에서 `GET http://host.docker.internal:18776/api/lab/reports`를 호출한다. 이 자격은 운영 모의계좌의 발행 보고서 조회에만 사용한다. 대시보드와 Lab은 한국 거래일 08:30 시장 보고서와 18:00 매매·포트폴리오 보고서를 같은 저장소에서 조회한다. 보고서 시각은 한국 표준시 기준이다.

같은 키로 `GET /api/lab/desk`도 조회할 수 있다. Lab의 공개 운용 데스크용 요약으로, 금액·수량·가격 없이 누적 수익률(%), 자산 비중(%), 체결 방향, 전략 성적표, 발행된 보고서 제목만 담는다. 모든 값은 한국 시간 전날까지의 기록이며 당일 주문과 평가는 다음 날 반영된다([src/lab-desk.ts](../src/lab-desk.ts)).

### 브랜치별 배포

`develop`은 개발, `main`은 운영에 대응한다. 두 브랜치의 정상 push와 pull request에서 서버·DB 검증과 Windows x64 Release 빌드가 동작한다. 브랜치 push의 서버 검증이 통과하면 GHCR 이미지와 해당 커밋의 digest를 게시한다. Windows 워크플로의 `TradingDesk-Windows-x64-…` artifact에는 실행 파일, DLL, 리소스와 번들이 들어 있다. 다운로드한 ZIP을 풀고 `TradingDesk.exe`를 실행한다. Windows App Runtime 1.8 x64 및 Microsoft Visual C++ x64 재배포 패키지가 필요하다.

개인 Windows 서버는 GitHub의 성공한 배포를 60초 간격으로 조회할 수 있다. Git Credential Manager에 로그인된 GitHub 계정 또는 GitHub CLI 인증을 사용한다. 지정 저장소 접근과 Actions 읽기 권한이 필요하다. `GH_TOKEN`이 이미 설정된 경우 그 자격을 사용한다. 아래에서 마지막 설치 명령을 실행할 때만 자동 확인 작업을 등록한다.

```powershell
./ops/Delivery.ps1 -Repository juhyunk0820/kis-ai-trading -CheckAccess
./ops/Delivery.ps1 -Repository juhyunk0820/kis-ai-trading -Branch develop -Mode fixture
./ops/Install-Delivery.ps1 -Repository juhyunk0820/kis-ai-trading -Branch develop -Mode fixture
```

운영 모의계좌를 자동 배포하려면 6단계와 모의계좌 연결 후 `-Branch main -Mode paper`를 지정한다. 작업은 로그인한 Windows 사용자 권한에서만 실행된다. 서버나 GitHub에 외부 접근 포트를 추가하지 않는다. 작업을 중단하려면 Windows 작업 스케줄러에서 해당 `KisAiTrading-브랜치-모드` 작업을 중지한 후 사용 안 함으로 바꾼다.

배포기는 선택한 저장소의 브랜치 최신 커밋, 성공한 push 실행, release manifest, 이미지 digest를 대조한다. GHCR에 직접 접근할 수 없으면 같은 비공개 실행에 첨부된 Linux 이미지 archive를 받고 SHA256과 Docker 이미지 ID를 검사한다. 새 컨테이너가 정상 기동에 실패하면 이전에 실행 중이던 앱 이미지로 되돌리며, DB 볼륨을 유지한다. 설치한 호스트의 Compose 파일이나 PowerShell 운영 스크립트에 변경이 있다면 이 작업 폴더도 해당 릴리스에 맞춰 갱신해야 한다.

### 자동 배포가 멈췄을 때

증상: `main`에 머지했는데 9444(운영 모의, `127.0.0.1:18776`)가 예전 화면 그대로다. 배포는 머지 뒤 보통 몇 분 안에 끝나므로 10분이 지나도 그대로면 아래를 본다.

```powershell
Get-ScheduledTask -TaskName 'KisAiTrading-*' | Get-ScheduledTaskInfo | Select-Object TaskName, LastRunTime, LastTaskResult
(Get-ScheduledTask -TaskName 'KisAiTrading-main-paper').Actions.Execute
Get-Content "$env:LOCALAPPDATA\KisAiTrading\production\paper\deployed.json"
```

- `deployed.json`은 배포가 끝까지 성공했을 때만 바뀐다. 커밋이 `main` 최신과 다르면 작업 상태(`State`), `LastTaskResult`, 작업이 가리키는 실행 파일(`Actions.Execute`)을 차례로 본다. `LastTaskResult`가 `2147942402`(0x80070002, 파일 없음)처럼 실행 파일을 못 찾았다는 값이고 그 경로가 실제로 없으면 작업이 시작조차 못 한 것이다. `267014`(0x41306, 사용자가 끝냄)나 `267009`(0x41301, 실행 중)는 실패가 아니다.
- 2026-12-11에 실제로 있었던 원인: 작업이 다른 앱(Codex)에 딸린 버전 폴더 안의 `pwsh.exe`(`C:\Program Files\WindowsApps\<패키지>_<버전>_…\pwsh.exe`)를 가리키고 있었는데, 그 앱이 업데이트되며 폴더가 사라졌다. 이틀 동안 배포가 멈췄고 `main`보다 27커밋 뒤처졌다.
- 고치기: 작업을 지우고 다시 등록한다. `Install-Delivery.ps1`은 이제 버전이 바뀌어도 경로가 그대로인 PowerShell 7(`C:\Program Files\PowerShell\7\pwsh.exe` 또는 Store 설치의 `%LOCALAPPDATA%\Microsoft\WindowsApps\Microsoft.PowerShell_8wekyb3d8bbwe\pwsh.exe`)만 고르고, 버전 폴더·`.cache` 안의 실행 파일은 거부한다. 없으면 `winget install Microsoft.PowerShell` 뒤 다시 실행한다.

```powershell
Stop-ScheduledTask -TaskName KisAiTrading-main-paper
# 감시 프로세스가 끝나 delivery.lock을 놓을 때까지 기다린다.
while (Get-CimInstance Win32_Process -Filter "Name='pwsh.exe'" | Where-Object { $_.CommandLine -like '*Delivery.ps1*-Branch main*-Watch*' }) { Start-Sleep -Seconds 2 }
Unregister-ScheduledTask -TaskName KisAiTrading-main-paper -Confirm:$false
./ops/Install-Delivery.ps1 -Repository juhyunk0820/kis-ai-trading -Branch main -Mode paper
```

- 등록 직후 작업이 시작되어 60초 안에 새 릴리스를 확인한다. DB 이미지가 바뀐 릴리스(예: pgvector)면 DB 컨테이너만 새로 만들고 볼륨은 그대로 쓴다.
- DB 로그의 `SAVEPOINT can only be used in transaction blocks`는 문제가 아니다. `src/db.ts`의 `atomic()`이 먼저 SAVEPOINT를 시도하고, 트랜잭션 밖이면(오류 25P01) BEGIN으로 다시 연다.
- 서버 상태 확인: 로그인 없이 `GET /health`(DB까지 확인, `{"ok":true,"mode":"paper"}`)를 본다. `/api/...`는 로그인이 필요해 401이 정상이다. 새 화면이 들어갔는지는 바뀐 웹 파일(예: `/aiops.js`)이 200인지로 본다.

## 거래소 달력 갱신

기본 정규장과 특수일은 `src/sessions.json`에서 검토 일자, 공식 출처 URL, 시장별 적용 기간과 함께 관리한다. 한국 연초·수능일처럼 시각 확정 공지를 기다리는 날은 `unknown` 목록에 두며 신규 주문이 보류된다. 거래소가 임시 휴장·단축을 발표하면 해당 공지 URL과 날짜를 기록한 검토본을 배포한다. 현재 운영 중인 특정 환경에는 아래 명령으로 먼저 반영할 수 있다. 서버가 5초 안에 새 파일을 확인한다.

```powershell
node ops/refresh-calendar.mjs ./reviewed-sessions.json
node ops/refresh-calendar.mjs ./reviewed-sessions.json "$env:LOCALAPPDATA\KisAiTrading\production\paper\data"
```

정규장 시작은 포함하고 종료는 제외한다. `pre`는 주문 전 준비에 사용하는 개장 전 4시간이며, 삼성전자·나스닥 종목의 거래일은 각각 서울·뉴욕 기준으로 계산한다. 달력은 정규장 일정을 판단하며 거래소의 개별 종목 거래정지나 시세 구독 권한은 실제 브로커 응답에서 확인한다.
