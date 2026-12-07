# Windows 홈 서버 운영

프로젝트 루트에서 PowerShell 7을 사용한다. 로컬 검증 환경에는 Node.js 26.14.0, Docker Desktop의 WSL2 Linux 엔진, Docker Compose가 필요하다. 서버와 데이터베이스는 컨테이너에서 실행된다. React Native 앱과 브라우저를 닫아도 서버는 계속 동작한다. Windows 절전·종료 중에는 시세 수신과 주문이 중단된다. 재로그인 시 자동 복구하려면 Docker Desktop의 로그인 시 실행 설정을 사용한다.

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

검증이 끝나면 홈 서버의 Windows PowerShell 5.1 또는 PowerShell 7에서 아래 명령을 한 줄씩 실행한다. 오너 비밀번호는 이 앱에 로그인할 때 사용할 새 비밀번호다. 12자 이상으로 정하고 확인란에 한 번 더 입력한다. KIS 계좌번호 8자리와 계좌 상품 코드 2자리를 구분해서 입력한다. OpenAI 모델 칸에는 해당 프로젝트가 사용할 수 있는 모델 ID를 입력한다. 키·시크릿·암호 입력은 화면에 표시되지 않는다.

```powershell
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider Owner
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider KIS
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider OpenAI
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider DART
./ops/Stack.ps1 -Action up -Deployment production -Mode paper
```

DART 등록은 선택이다. OpenDART 인증키(40자)를 등록하면 서버가 30분마다 코스피·코스닥 공시 목록을 받아 위험 공시(상장폐지·관리종목, 횡령·배임, 회생·부도, 거래정지, CB·BW·EB·유상증자, 감자, 조회공시, 주식담보, 투자경고·위험)를 분류한다. 처음 등록하면 최근 90일을 하루 세 날짜씩 채운다. 키가 없으면 KIS 종목 마스터의 관리종목·거래정지·투자경고 표시만 위험 규칙에 쓴다.

모의 서버가 이미 실행 중이라면 마지막 명령을 `./ops/Stack.ps1 -Action reload -Deployment production -Mode paper`로 바꾼다. 등록 파일은 OneDrive와 Git 작업 폴더 밖의 `%LOCALAPPDATA%\KisAiTrading\production\paper\data\credentials.json`에 저장한다. 디렉터리 권한은 현재 Windows 계정, SYSTEM, 로컬 관리자에게만 부여한다. 디스크에 저장된 JSON은 평문이며 보호 범위는 이 Windows 접근 권한과 호스트의 디스크 보안 설정에 따른다.

실전 전환 시 같은 등록 명령의 `-Mode`를 `live`로 지정해 실전 계좌를 별도로 연결한다. 실제 주문 승인은 앱의 실전 활성화와 주문 검토 절차를 따른다. 키 등록이나 서버 재배포는 승인 상태를 새로 켜지 않는다.

## GitHub Actions와 홈 서버 반영

### 오너 전용 Lab 보고서 연결

홈 서버에서 `./ops/Initialize-LabReportReader.ps1`을 실행하면 운영 모의계좌 보고서 조회용 키를 한 번 생성한다. 다시 실행해도 같은 키를 유지한다. 파일 위치는 `%LOCALAPPDATA%\KisAiTrading\production\paper\data\lab-report-token`이다. Lab 배포에서는 해당 파일 하나를 웹 컨테이너의 `/run/secrets/kis_report_reader`에 읽기 전용으로 연결한다. 토큰 값은 Compose 환경 변수나 브라우저에 전달하지 않는다.

Lab은 오너 로그인 뒤 서버에서 `GET http://host.docker.internal:18776/api/lab/reports`를 호출한다. 이 자격은 운영 모의계좌의 발행 보고서 조회에만 사용한다. 대시보드와 Lab은 한국 거래일 08:30 시장 보고서와 18:00 매매·포트폴리오 보고서를 같은 저장소에서 조회한다. 보고서 시각은 한국 표준시 기준이다.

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

## 거래소 달력 갱신

기본 정규장과 특수일은 `src/sessions.json`에서 검토 일자, 공식 출처 URL, 시장별 적용 기간과 함께 관리한다. 한국 연초·수능일처럼 시각 확정 공지를 기다리는 날은 `unknown` 목록에 두며 신규 주문이 보류된다. 거래소가 임시 휴장·단축을 발표하면 해당 공지 URL과 날짜를 기록한 검토본을 배포한다. 현재 운영 중인 특정 환경에는 아래 명령으로 먼저 반영할 수 있다. 서버가 5초 안에 새 파일을 확인한다.

```powershell
node ops/refresh-calendar.mjs ./reviewed-sessions.json
node ops/refresh-calendar.mjs ./reviewed-sessions.json "$env:LOCALAPPDATA\KisAiTrading\production\paper\data"
```

정규장 시작은 포함하고 종료는 제외한다. `pre`는 주문 전 준비에 사용하는 개장 전 4시간이며, 삼성전자·나스닥 종목의 거래일은 각각 서울·뉴욕 기준으로 계산한다. 달력은 정규장 일정을 판단하며 거래소의 개별 종목 거래정지나 시세 구독 권한은 실제 브로커 응답에서 확인한다.
