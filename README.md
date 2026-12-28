# KIS AI Trading

**국내·미국 주식의 장전 판단부터 주문·체결, 계좌 성과까지 한 거래의 근거를 따라가는 개인 운용 시스템입니다.** 한국투자증권(KIS) 모의계좌를 홈 서버에서 운용하고, 웹과 Windows에서 같은 기록을 확인합니다.

[화면별 사용 안내](docs/ui/README.md) · [문서 전체 목차](docs/README.md) · [구현·검증 현황](docs/review/README.md) · [변경 이력](CHANGELOG.md) · [Windows 배포본](https://github.com/juhyunk0820/kis-ai-trading/releases/tag/desktop-latest)

## 해결하려는 문제

| 운용 중 생기는 질문 | 설계한 방식 | 먼저 열 화면 |
| --- | --- | --- |
| 후보는 있는데 왜 매수하지 않았나? | 후보·구매력·모델 판단·주문 검사·체결을 시장과 거래일별로 연결합니다. 매수·매도 보류와 미선정을 구별합니다. | 운용 데스크 → AI 판단 → 판단 추적 |
| 이 주문은 누가 결정했고 몇 주가 체결됐나? | 장전 AI·자동 채택 전략·오너 지시를 나누고 주문번호와 누적 체결을 대조합니다. | 주문·체결 → 거래 일지 |
| 평가액이 올랐는데 실제 수익도 늘었나? | 입출금, 수수료·세금, 환산 근거와 대조가 끝난 구간을 구분합니다. AI 판단은 별도 표본으로 평가합니다. | 자산·성과 → 성과 분석 또는 AI 성과 |
| 당시 판단의 근거를 다시 확인할 수 있나? | AX가 허용된 자료와 기록 사이의 연결을 조회합니다. 발행본과 현재 조회 결과의 시점을 구분합니다. | AX·보고서 → 근거 추적 또는 보고서 보관함 |

[공개 데모 보기](https://juhkang-lab.tail85afb5.ts.net/projects/kis-ai-trading) · Lab의 공개용 요약과 오너 전용 대시보드는 제공 범위가 다릅니다. 아래는 v1.0.8의 합성 계좌입니다. 오른쪽 **장전 AI 자동매매 → 주문 상세**를 누르면 [10주 중 6주가 체결된 사례](docs/ui/README.md#부분-체결-화면-읽기)처럼 원주문과 잔고를 대조할 수 있습니다.

![합성 계좌 운용 데스크의 시장별 진행 단계와 부분 체결](docs/screenshots/v1.0.8-home.png)

<!-- release:start -->
## v1.0.8 / FIX · DATA · UI · IMPROVE · DOCS / 2026-12-29

### 주문 상태와 재무 자료 확인 개선

주문 중지와 대조 범위를 명확히 하고 수집 자료와 Windows 업데이트 상태를 더 정확하게 표시합니다.

- [FIX] 13F 공시와 상세를 함께 저장하고, 보유 수량 증감과 평가 비중을 구별합니다.
- [DATA] 전년도 자료가 빠지면 연속 흑자와 전년 대비 성장을 가산하지 않습니다.
- [UI] 직접 채택한 주문의 정지 범위, 접수 대조 대상과 미국 구매력 확인 경로를 안내합니다.
- [IMPROVE] AI 운영에서 모델 비교로 바로 이동하고 외부 조회 범위와 검색 비용 조건을 확인합니다.
- [FIX] Windows 설치 중 다시 로그인하면 진행 상태를 복원하고 동시 설치와 복구 오류를 구분합니다.
- [DOCS] 기능별 사용법과 검증 범위를 메뉴별로 연결했습니다.
<!-- release:end -->

## 구조와 실행 순서

```mermaid
flowchart LR
  subgraph source["시장과 계좌"]
    K["KIS · 시세와 체결"]
    X["SEC · DART · 뉴스"]
  end
  subgraph host["홈 서버 · Docker"]
    W["수집·거래 작업자"] --> D[("PostgreSQL · pgvector")]
    D --> S["후보 선정과 장전 AI"]
    S --> G{"주문 검사"}
    G -->|허용| O["전송·대사"]
    G -->|보류| D
    O --> D
    D --> A["평가 · AX · 보고서"]
    A --> R["인증 API · 갱신 알림"]
    D --> R
  end
  K --> W
  X --> W
  O --> K
  R --> U["웹 · Windows"]
  U -->|오너 지시와 승인| G
  D --> L["Lab 공개용 요약"]
```

1. **장전**에 시장별 달력과 저장된 일봉을 기준으로 후보를 좁힙니다. 미국 매수는 종목·가격별 KIS 구매력 근거를 봅니다. 모델이 제안한 매수·매도와 보류 사유를 남깁니다.
2. **장중**에 서버가 시장 상태, 주문 출처와 위임 범위, 주문 가능 수량을 확인합니다. 접수 후 체결 수량을 별도로 조회합니다. 결과가 불분명하면 원주문을 먼저 대조합니다.
3. **장후**에 거래 일지와 잔고를 모으고 모델 판단을 이후의 가격·지수와 비교합니다. 오너가 확인한 계좌 명세를 반영하고 자료가 부족한 계산은 보류합니다. 정기 보고서와 비교 실험은 별도로 관리합니다.
4. **필요할 때** 웹이나 Windows에서 같은 기록을 조회합니다. AX 대화의 주문·변경은 확인 카드에서 승인합니다. 앱을 닫아도 서버의 자율 작업은 계속됩니다. 호스트가 절전 상태이거나 Docker가 멈추면 수집과 전송도 멈춥니다.

[구성 요소와 호출 관계](docs/architecture/README.md) · [매매 경로와 정지 범위](docs/order-classes.md) · [자동매매가 진행되지 않을 때](docs/operation-guide.md)

## 기능 지도

| 역할 | 기능과 연결 | 상세 문서 |
| --- | --- | --- |
| 시장 자료 수집 | KIS 시세·일봉·호가, 잔고·주문·체결과 통화별 근거를 수집합니다. | [KIS](docs/data/kis/README.md) |
| 기업과 사건 조사 | SEC의 13F 보유 수량 변화와 연간 재무, DART 공시, 종목 기사의 시점과 출처를 구분합니다. | [SEC](docs/data/sec/README.md) · [DART](docs/data/dart/README.md) · [뉴스](docs/data/news/README.md) |
| 전략과 판단 | 시장별 조건·가중치·프롬프트, 백테스트, 시그널과 추천 전략의 채택 방식을 조정합니다. | [장전 선정](docs/trading/preopen.md) · [전략 시험](docs/trading/rules.md) |
| 실행과 통제 | 서버의 실행 검사와 오너 확인, 증권사 접수·체결 대사와 미확정 처리를 연결합니다. | [주문 실행](docs/trading/execution.md) |
| 자산과 평가 | 보유 비중, 기간별 손익과 지수 비교, 일별 명세, 판단 원본과 고정 집단을 읽습니다. | [계좌 성과](docs/performance/account.md) · [판단 평가](docs/performance/assessment.md) |
| AX와 근거 | 대화·승인 카드·보관함을 사용하고 원본과 연결된 근거를 추적합니다. | [대화](docs/ax/chat/README.md) · [보고서](docs/ax/reports/README.md) · [근거와 검색](docs/ax/evidence/README.md) |
| AI 운영 | 트레이스, 역할별 모델·사용량과 비용 한도, 모델 비교, 적용·복구 상태를 확인합니다. | [AI 운영](docs/ax/operations/README.md) |
| 서비스 운영 | 로그인·기기 관리, 자동 배포, 백업·복구, 버전 공지와 업데이트를 다룹니다. | [운영](docs/operations/README.md) · [Windows](docs/operations/windows.md) |

## 실행 환경과 한계

- **합성 계좌**에서 화면과 흐름을 시험합니다. **모의계좌**는 실제 KIS 모의 서버에 주문이 전송될 수 있습니다. **실전** 전환은 별도의 검증과 승인 대상입니다. 이번 검토에서 실전 등록이나 주문을 수행하지 않았습니다.
- 실시간 제공 여부는 시장·구독·조회 권한에 따라 다릅니다. 13F는 공개된 분기의 자료입니다. 모든 시세가 실시간이거나 모든 비용이 자동으로 확정된다고 전제하지 않습니다.
- 모델 비교와 장기 성과는 표본·거래일·기준 시점에 영향을 받습니다. 모델 또는 전략 적용은 별도 결정입니다. Android와 macOS 전용 앱은 후속 범위입니다.

## 소스에서 시작하기

Node.js 26.14.0과 PowerShell 7을 기준으로 합니다. 로컬 화면과 DB에는 Docker Desktop의 Linux 엔진이 필요합니다. 처음에는 [홈 서버 설치 및 환경 분리](ops/README.md)에서 개발용 합성 계좌를 선택하세요.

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

DB 환경 없이 일부 통합 시험은 생략됩니다. [격리 DB 실행과 검증 범위](docs/review/README.md)를 함께 확인하세요. 서버는 [src](src/), 웹은 [web](web/), React Native Windows 앱은 [desktop](desktop/), 배포·복구는 [ops](ops/), CI는 [GitHub Actions](.github/workflows/)에 있습니다. 인증값과 계좌 원본은 저장소에 넣지 않습니다.

## 버전별 변화

| 버전 | 주요 변화 |
| --- | --- |
| 0.1~0.3 | 모의 운용 기반, 버전·공지와 로그인 유지, 주문 상태와 시세 수집 품질 |
| 0.4~0.5 | 판단 평가·Airflow 비교, AX 반복 업무와 모델 운영 |
| 0.6~0.9 | 금융 개체와 근거 연결, GraphRAG 조회, 장전 판단의 격리 비교와 운영 점검 |
| 1.0.0~1.0.2 | 판단 원본·장기 비교, 운용 중심 메뉴, 기간별 성과 |
| 1.0.3~1.0.5 | 기기 로그인, 계좌 대사와 중복 보완, 화면 배율과 재조회 |
| 1.0.6~1.0.8 | Windows 업데이트·실행기·스크롤, 수집 정합성, 주문과 AI 운영 안내, 문서 자동 점검 |

[버전별 전체 공지](CHANGELOG.md) · [공지 작성과 버전 규칙](docs/versioning.md) · [설치와 백업](docs/releases.md)

## 출처와 라이선스

- [TradingView Lightweight Charts](https://www.tradingview.com/lightweight-charts/) · Apache-2.0
- [SBHNews](https://www.sbhnews.com/data-use) 공개 경제 기사 · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). 보고서의 분석은 기사와 계좌 자료로 재구성한 해설입니다.
