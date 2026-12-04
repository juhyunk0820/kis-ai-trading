# KIS AI Trading

Windows React Native 운용 데스크와 본인 전용 웹이 같은 홈 서버의 계좌 원장을 조회한다. Docker 안의 Node.js 26.14.0 LTS 서버가 사용자의 로그인 세션과 독립적으로 국내·미국 주식의 자료를 수집하고 운용한다. Android 및 macOS 네이티브 패키지는 후속 범위다. macOS에서는 개인 웹을 이용할 수 있다.

## 실행

홈 서버 PC에서 Windows 앱을 실행하면 기본 주소는 [운영 모의계좌](http://127.0.0.1:18776)다. `production / paper`에 등록한 오너 비밀번호로 로그인한다.

Windows에서 `./ops/Stack.ps1 -Action up`을 실행하면 개발용 합성 계좌가 [운용 데스크](http://127.0.0.1:18765)에 열린다. 샘플을 보려면 Windows 앱의 홈 서버 주소를 `http://127.0.0.1:18765`로 바꾸고 **검증용 합성 계좌 열기**를 선택한다. 새 환경에서 소스를 빌드할 때는 아래 순서를 사용한다.

```powershell
npm ci
npm ci --prefix desktop
npm --prefix desktop run bundle
npm --prefix desktop run build:windows
& './desktop/windows/x64/Release/TradingDesk.exe'
```

Windows x64 앱은 Windows App SDK 1.8 런타임 및 Microsoft Visual C++ 런타임이 필요하다. 빌드에는 Visual Studio 2022 C++ 도구와 Windows SDK가 필요하다. 비공개 Actions의 Windows 작업은 실행 파일, 모듈과 번들을 함께 제공한다.

## 기능과 운영

웹과 Windows의 **전략 설정**에서 국내·미국의 1차 후보 조건, GPT 매매 프롬프트 및 개인 고려사항을 따로 저장할 수 있다. [전략 설정 테스트 절차](docs/strategy-testing.md)

- 서버는 KIS 공개 종목 마스터와 일봉을 순환 수집하고, 보유 종목과 최근 변동률로 후보군을 구성한다. 정규장 개장 전 30분 동안 GPT에 파생 지표와 공개 발표를 제공해 후보, 매매 방향, 수량과 지정가를 결정한다. 후보가 없다는 판단도 저장한다. 수집한 종목 수와 분석 범위는 작업 상태에서 확인한다.
- 장중에는 거래 달력, 계좌 환경, 운용 상태, 주문가능수량 또는 매도가능수량을 확인하고 정규장 지정가 주문을 보낸다. 서버는 의도를 먼저 저장하고 KIS 주문번호로 누적 체결을 대조한다. 응답 유실 시 후속 송신을 보류하고 오너가 KIS 주문번호를 대조할 수 있다.
- 실시간 구독 대상은 계좌 보유·후보·관찰 종목 순으로 선정하며 KIS 지원 채널과 동시 구독 한도를 따른다. 미국 모의 종목과 구독을 제공하지 않는 지수는 조회 시각과 종류를 표시한다.
- 포트폴리오는 통화별 현금, 보유 비중, 평가 이력, 거래 일지를 제공한다. 입출금을 확인한 구간의 수익률을 연결한다. 모의 API에서 통합 NAV나 환율을 제공하지 않는 경우에는 확인 가능한 국내외 평가 항목을 표시한다. 매도 기준 원가가 확인된 주문은 해당 통화의 비용 전 실현손익을 계산한다.
- 운용 데스크의 자동매매 현황에서 거래일별 장전 판단, KIS 주문 접수, 매수·매도 체결 수량과 다음 판단 시각을 확인한다. 시장·후보에서 국내·미국 시장을 전환하고 종목명이나 코드로 일봉, 호가, 회사별 공시와 재무제표 원문을 조회한다. 미국 모의 호가에는 KIS 제공 범위를 표시한다. 미국 SEC 자료 자동 조회는 운영자가 `SEC_USER_AGENT`에 SEC 요청용 프로그램 이름과 연락처를 설정하면 제공한다.
- AX·보고서에서 과거 평가서를 종류별로 찾고 오너의 질문·답변을 다시 열 수 있다. 같은 계좌 환경의 이전 대화도 참조한다. 보고서는 지정한 한국 시간과 국내·미국 장 마감에 발행하고 보관한다.
- 뉴스 원천은 미국 연방준비제도와 유럽중앙은행의 공식 발표, SBHNews 공개 경제 기사다. SBHNews RSS를 15분 간격으로 확인해 기사 제목·요약·원문 주소·발행 및 수신 시각을 저장한다. 종목 상세는 회사명이나 종목 코드가 연결된 기사를 보여 준다. GPT 매매 판단과 보고서에는 최근 7일의 관련 종목 또는 시장 기사, 시점과 출처를 함께 전달한다. 보고서의 분석은 기사와 계좌 자료를 바탕으로 재구성한 해설이다. [SBHNews 원문 및 이용 안내](https://www.sbhnews.com/data-use) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- 개발과 운영, 합성·모의·실전은 각각 다른 PostgreSQL 볼륨과 자격 디렉터리를 사용한다. 운영 모의 서버는 `http://127.0.0.1:18776`이다. Windows와 Docker가 실행 중이어야 서버가 작동한다.
- [홈 서버 배포와 6단계 이후 키 등록](docs/implementation.md) · [GitHub Actions](https://github.com/juhyunk0820/kis-ai-trading/actions)

## 설계 자료

- [앱 시작과 전체 흐름도](design/app-flow.html) · [전체 구조 한 장](design/flow-overview.svg) · [Graphify 앱 동선 모델](design/app-flow.json)
- [기능·화면 설계서](design/architecture.html)
- [현재 구현의 코드 그래프](design/code-graph.json) · 서버·데스크톱·웹·테스트에서 Graphify CLI로 추출한 함수와 의존 관계. SQL 스키마와 동적 호출은 설계도와 통합 테스트로 함께 확인한다.
- [Graphify 기능 관계도](design/graph.html) · [편집 가능한 방향성 그래프](design/graph.json)
- [Windows·Android 비교 이미지](design/previews/overview.png)

## Graphify로 따라가는 기능

| 시작 | 기능과 정보의 이동 | 화면에서 확인할 것 |
|---|---|---|
| KIS 모의 시세 | 시세 수집 → 시세·환율 이력 → 장전 분석 → AI 후보 선정 | 시세 기준일, 수신 시각, 사용한 근거 |
| AI 후보 선정 | 매매 판단 → 주문 검증 → 주문 원장 → 모의 주문 전송 | 후보·보류 이유, 방향·수량, 주문 접수 |
| 모의 주문 전송 | 체결 대사 → 체결 원장 → 보유·현금 → 계좌 평가 → 개인 조회 API → 포트폴리오 화면 | 부분체결 수량, 원화 평가, 수익률과 비중 |
| 체결 원장 | 매매 일지 → AX 근거 조회 → AX 답변 → AX 대화 화면 | 답변에서 해당 주문·체결·평가로 돌아가기 |
| 출처 저장 | AX 근거 조회 → 정기 평가서 → 보고서 알림 → 일지·평가서 화면 | 출처와 작성 시각, 비용 확정 여부, 보고서 버전 |
| 본인 기기 | 사설 Tailscale → 오너 인증 → 개인 조회 API → 화면 갱신 스트림 | 같은 계좌·환경의 같은 평가 버전 |
| 실전 주문 의도 | 주문 원장 → 실거래 검토·활성화 → 실전 주문 전송 → 체결 대사 | 오너 활성화 및 검토 기록, 실전 전용 주문·체결 내역 |
| 배포와 복구 | GitHub Actions → main 운영 배포 → 매매 작업자 → 재시작·복구 → 체결 대사 | 미확정 주문의 브로커 대조, 중복 전송 방지 |

`design/graph.json`은 노드의 고정 ID와 표시 이름, 출처, 제안 여부를 보관한다. 각 연결에는 `source`, `target`, 관계 이름과 확인 상태가 있다. 검사 기준은 2026년 12월 3일이다. `INFERRED`는 새 앱 설계에서 명시한 연결, `EXTRACTED`는 Graphify 클라우드가 기존 Lab 소스에서 확인한 호출이다. 검증한 기존 연결은 `juhyunk0820/lab`의 `readOwnerConsoleData() → requireOwner()` 한 건이며 커밋은 `b2a2ce57a9019d99c7442038103f0c19312cd5f1`이다.

이 폴더에서 테스트한 로컬 Graphify CLI는 0.9.109다. 기능 이름은 작은따옴표나 큰따옴표로 감싸 조회할 수 있다.

```powershell
graphify path "AI 후보 선정" "모의 주문 전송" --directed --graph design/graph.json
graphify path "체결 원장" "AX 답변" --directed --graph design/graph.json
graphify explain "계좌 평가" --graph design/graph.json
graphify explain "sendIntent" --graph design/code-graph.json
```

Graphify 클라우드 플러그인에서 새 프로젝트 자체를 검색하려면 추후 이 독립 저장소를 GitHub와 Graphify에 연결하고 인덱스를 생성한다. 현재 계정 플랜에서 문서 인덱싱 대상은 루트 README다. 이 문서는 설계 경로를 보관하며, 실제 코드가 생기면 구현 심벌과 테스트를 그 시점의 커밋에서 별도로 조회한다.
