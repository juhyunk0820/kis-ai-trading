# v1.0.8 기능과 화면 검토

[문서 목차](../README.md) · [화면표](../ui/README.md) · [실행 구조](../architecture/README.md) · [공지](../../CHANGELOG.md)

검토 기준은 저장소의 코드와 격리 환경이다. 운영 계좌의 내역이나 수익을 공개 자료로 옮기지 않는다. 이 문서의 검증은 화면·계산·통제 기능에 관한 것이며 특정 시장일의 거래나 투자 성과를 보증하지 않는다.

## 목표별 판정

| 운용 목표 | 구현·연결 확인 | 한계 또는 별도 증거 |
| --- | --- | --- |
| 앱을 닫아도 수집과 판단이 계속되는가 | [서버](../../src/server.ts)가 작업자·온톨로지·보고서·평가를 시작한다. [운영 점검](../operations/README.md)에서 지연과 누락을 살핀다. | PC 절전, Docker 중단, 감시 프로세스 종료는 별도 문제다. 장시간 무중단 실측과 다르다. |
| 국내·미국 시장 자료를 조건에 맞게 쓰는가 | [KIS](../data/kis/README.md)에서 거래일·수신 경로·시각을 구분한다. [공시·재무](../data/README.md)는 수집 시점과 기준일을 분리한다. | 종목별 실시간 수신은 시장과 구독 조건을 탄다. 장중 수신은 별도 실측한다. |
| AI가 매수·매도·보류를 판단하고 주문까지 이어지는가 | [후보·판단](../trading/preopen.md), [위임 범위·오너 지시](../order-classes.md), [전송과 체결](../trading/execution.md)이 분리돼 있다. | 승인·접수는 체결이 아니다. 당일 보류의 원인이나 과거 주문의 최종 상태는 실제 경위와 증권사 근거가 필요하다. |
| 운용 결과를 설명할 수 있는가 | [계좌·종목](../performance/account.md)과 [AI 표본](../performance/assessment.md)의 기간·비용·지수를 구분한다. | 확정 명세가 빠지면 순손익은 보류한다. 장기 비교의 실제 표본과 사용자 직접 실험은 합성 결과로 대체할 수 없다. |
| 질문·보고서·운영 변경을 구분하는가 | [대화와 주문](../ax/chat/orders.md), [근거](../ax/evidence/README.md), [정기 발행](../ax/reports/README.md), [비교 실험](../ax/operations/quality.md)의 경계와 권한을 확인했다. | 도구 선택의 실제 정확도·비용·작업 시간 개선은 별도 측정 대상이다. |
| 웹과 Windows에서 같은 개념을 쓰는가 | [공통 키](../../web/desk-core.js)와 [네이티브 연결](../../desktop/src/desk-navigation.ts)은 같은 순서·표시 조건을 사용한다. | 모달·WebView2·네이티브 설치는 구현이 다르다. 아래 차이를 검증 범위에 반영한다. |

## 설계와 화면을 대조한 결과

- **운용 데스크·시장 탐색**에서 시장과 거래일을 바꿔 보는 것과 종목의 과거 자료를 여는 것을 구분한다. 13F의 수량 변화와 평가 비중은 다른 값이다. 미국 구매력은 운용 데스크 상세와 운영 점검에서 확인한다.
- **AI 판단·주문·체결**에서 원제안 → 허용 수량 → 접수 → 누적 체결 순으로 확인한다. 직접 채택한 시그널과 자동 전략은 정지 범위가 다르다. KIS 원주문번호 직접 대조는 웹에서 진행하며 Windows는 해당 경로를 안내한다.
- **자산·성과**에서는 두 앱이 계산과 차트 표현을 공유한다. Windows는 네이티브 창 크기와 WebView2의 스크롤 전달을 추가로 처리한다. **일별 명세**는 AI 판단의 모의계좌 전용 화면이다. 성과 분석에서도 해당 날짜 확인으로 이동한다.
- **AX·보고서·전략 관리**에서는 채팅의 조회와 승인, 미리보기와 발행, 백테스트와 채택을 각각 구분한다. 시장 신호가 모두 실제 매매로 이어지지는 않는다.
- **운영 관리**에서 모델 변경의 영향과 조회 권한을 사전에 알린다. 웹 공지사항은 대화상자로 열리고 Windows는 업데이트 동작이 포함된 화면으로 열린다. 웹은 대화상자를 닫고 다른 화면으로 이동한다.

## 이번 버전에서 처리한 사항

| 이슈 | 확인한 차이와 조치 | 확인 방법 |
| --- | --- | --- |
| [#145](https://github.com/juhyunk0820/kis-ai-trading/issues/145) | 오래된 현황·메뉴 경로를 정정하고 공급원별 문서와 화면표를 연결 | [문서·메뉴 검사](../../ops/verify-docs.mjs), 버전 검사 |
| [#146](https://github.com/juhyunk0820/kis-ai-trading/issues/146) | 복원 경고 전에 잠금을 놓고 이미 실행 중인 도구를 다시 감시한다. | [네이티브 임시 설치](../../desktop/test/Native-Update.Tests.ps1), [감시 시험](../../desktop/test/update-monitor.test.mjs) |
| [#147](https://github.com/juhyunk0820/kis-ai-trading/issues/147) | 13F 공시와 상세를 함께 저장하고 수량 필터를 수정했다. 과거의 빈 공시는 수집 대상인 최근 두 보고기간에 한해 재시도한다. | [DB 실패·재수집](../../test/support/gurus.mjs), [화면](../../test/gurus.test.ts) |
| [#148](https://github.com/juhyunk0820/kis-ai-trading/issues/148) | 전년도 결측과 비연속 연도의 비교 가산을 제거했다. 가중치 설정은 같아도 다음 계산에서 점수와 후보 순위가 달라질 수 있다. | [재무 회귀 시험](../../test/financials.test.ts) |
| [#149](https://github.com/juhyunk0820/kis-ai-trading/issues/149) | 모델 비교·도구 조회·구매력 위치와 모델 변경 영향, 외부 AI 범위를 안내한다. | [AI 운영 화면](../../test/aiops-navigation.test.ts), [미국 구매력](../../test/us-buying-power.test.ts) |
| [#150](https://github.com/juhyunk0820/kis-ai-trading/issues/150) | 직접 지시와 자동 전략의 제어 범위를 양쪽 화면과 AX 도구 설명에 맞췄다. | [화면과 설명](../../test/mandate.test.ts), [주문 제어](../../test/mandate-orders.test.ts) |
| [#151](https://github.com/juhyunk0820/kis-ai-trading/issues/151) | 격리 DB 대상 파일의 수동 나열로 생긴 누락을 보완했다. | [DB 실행기](../../ops/verify-store.mjs)의 파일 수와 생략 건수 |
| [#152](https://github.com/juhyunk0820/kis-ai-trading/issues/152) | 원주문번호 대조 폼을 접수 근거가 없고 대조 가능한 전송 상태에 맞췄다. | [웹 주문 상세](../../test/desk-web-selection.test.ts), [Windows 상태](../../desktop/test/desk-state.test.mjs) |

## 소스에서 시작하기

Node.js 26.14.0과 PowerShell 7을 기준으로 한다. 로컬 화면과 DB에는 Docker Desktop의 Linux 엔진이 필요하다. 처음에는 [홈 서버 설치 및 환경 분리](../../ops/README.md)에서 개발용 합성 계좌를 선택한다.

```powershell
npm ci
npm ci --prefix desktop
npm run release:check
npm run docs:check
npm run typecheck
npm test
npm --prefix desktop run typecheck
npm --prefix desktop test
```

DB 환경 없이 일부 통합 시험은 생략된다. [격리 DB 실행과 검증 범위](#효율과-검증-방법)를 함께 확인한다. 서버는 [src](../../src/), 웹은 [web](../../web/), React Native Windows 앱은 [desktop](../../desktop/), 배포·복구는 [ops](../../ops/), CI는 [GitHub Actions](../../.github/workflows/)에 있다. 인증값과 계좌 원본은 저장소에 넣지 않는다.

## 효율과 검증 방법

[버전별 측정표와 표본의 한계](benchmarks.md)에서 도구 호출, SQL 횟수, 필수 인용과 비용을 따로 비교한다.

1. `npm run docs:check`는 오너·체험 표시 조건을 합성·모의·실전 코드 분기별로 비교한다. 오너 메뉴는 각각 27·28·24개, 조회 조건은 14개다. 실제 실전 연결 여부와는 별개다. `npm run release:check`는 버전과 공지를 대조한다.
2. 루트와 desktop에서 각각 타입 검사와 단위 시험을 실행한다. [CI](../../.github/workflows/server.yml)에서는 격리된 개발용 합성 환경 안에 임시 DB를 만든다. `node ops/verify-store.mjs <개발용 Compose 프로젝트명>`은 `APP_MODE=fixture`와 `DEPLOY_ENV=development`를 확인하고 시험 후 해당 임시 DB를 제거한다. 서버의 기본 실행은 431건 통과·97건 생략, 격리 DB는 97개 파일 263건 통과·생략 0건이었다. 기본 실행에서 생략한 97건이 모두 격리 DB에서 통과한 것을 시험 이름별로 대조했다. Windows 단위 시험은 176건 통과했다. 실행 간 중복이 있어 통과 건수를 단순 합산하지 않는다.
3. 외부 연결을 막은 합성 계좌로 Edge에서 오너 세부 화면을 차례로 열었다. 390·1024·1440 CSS 픽셀에서 문서 가로 넘침, 데스크톱 폭 사이드바와 하단 영역의 겹침, 스크립트 오류를 확인했다. 주가 상세와 호가, 주문 상세, 보유 종목에서 성과로 이동, 점수 입력과 슬라이더 동기화, AI 운영의 모델 비교, 공지 닫기와 체험 권한을 확인했다. 일별 명세는 거래 작업자를 막은 별도 모의 모드에서 저장 없이 세 폭으로 열었다.
4. Windows는 [실행기](../../desktop/test/DeskLauncher.Tests.ps1)·설치 도구의 임시 테스트 앱으로 동시 실행, 백업, 실패 복원과 재시작을 검증했다. 네이티브 본 앱의 모든 메뉴를 각 DPI에서 직접 조작한 것은 아니다. 실제 PC의 설치와 서버의 장외 교체는 발행과 별도다.
5. [스냅샷](../../src/snapshot-feed.ts)은 겹치는 조회를 공유하고 표시값이 달라질 때 갱신한다. 성과 화면은 [공용 화면 모델](../unified-desk.md)을 사용한다. 거래·보고서·평가에 쓰는 원본의 갱신 주기가 서로 다르다. 지연 시간 백분위, 동시 사용자 부하, 장시간 가동률은 이번 검사에서 측정하지 않았다.

## 닫지 않은 검증 과제

- [미국장 관찰 #116](https://github.com/juhyunk0820/kis-ai-trading/issues/116) · [미확정 주문 #117](https://github.com/juhyunk0820/kis-ai-trading/issues/117) · [장중 시세 #118](https://github.com/juhyunk0820/kis-ai-trading/issues/118)는 실제 거래일과 증권사 근거가 필요하다.
- [평가 #119](https://github.com/juhyunk0820/kis-ai-trading/issues/119) · [모델 운영 #120](https://github.com/juhyunk0820/kis-ai-trading/issues/120) · [판단 근거 #128](https://github.com/juhyunk0820/kis-ai-trading/issues/128) · [GraphRAG #129](https://github.com/juhyunk0820/kis-ai-trading/issues/129) · [격리 비교 #130](https://github.com/juhyunk0820/kis-ai-trading/issues/130) · [마감 점검 #131](https://github.com/juhyunk0820/kis-ai-trading/issues/131)는 기능 구현과 실측 증거를 분리해 관리한다.
- [AX 생산성 #96](https://github.com/juhyunk0820/kis-ai-trading/issues/96)는 사용자 직접 측정, [실전 전환 #121](https://github.com/juhyunk0820/kis-ai-trading/issues/121)은 별도 승인, [플랫폼 확장 #123](https://github.com/juhyunk0820/kis-ai-trading/issues/123)은 별도 범위다. 전체 진행은 [통합 검증 #122](https://github.com/juhyunk0820/kis-ai-trading/issues/122)와 [로드맵 #112](https://github.com/juhyunk0820/kis-ai-trading/issues/112)에서 추적한다.
