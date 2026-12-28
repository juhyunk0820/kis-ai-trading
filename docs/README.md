# KIS AI Trading 문서

[프로젝트 목표와 최신 공지](../README.md) · [화면별 사용 안내](ui/README.md) · [전체 구조](architecture/README.md) · [검토 결과와 남은 과제](review/README.md)

처음 쓰는 경우에는 [로그인과 실행](operations/README.md)부터, 동작을 확인할 때는 [운용 가이드](operation-guide.md)부터 읽는다. 각 기능 문서에서 출처와 처리 방법, 사용자 화면, 실패 시 동작을 따라가고 필요하면 실제 코드와 검증 파일을 연다.

## 목적별로 찾기

| 하려는 일 | 시작 화면 | 확인할 근거 |
| --- | --- | --- |
| 매수하지 않은 이유 확인 | 운용 데스크 → 시장별 진행 단계 | [장전 선별·구매력·보류](trading/preopen.md) |
| 승인한 주문의 실제 결과 확인 | 주문·체결 → 거래 일지 | [전송·체결·재대조](trading/execution.md) |
| 화면의 금액과 계좌 명세 대조 | 자산·성과 → 성과 분석 | [계좌와 종목별 계산](performance/account.md) |
| AI가 사용한 자료 확인 | AI 판단 → 판단 추적 → 근거 추적 | [원본과 이후 결과](performance/assessment.md) |
| 채팅으로 복합 요청 보내기 | AX·보고서 → 대화 | [주문 카드·동시 보고서](ax/chat/orders.md) |
| 배포한 버전과 실행 중인 버전 비교 | 운영 관리 → 공지사항 | [서버 반영](operations/README.md) · [설치 복구](operations/windows.md) |

## 문서 트리

- [실행 구조](architecture/README.md)
  - [금융 용어와 사건의 구분](../GLOSSARY.md)
  - [웹·Windows의 화면 28개와 표시 조건](ui/README.md)
  - [화면 간 이동·기간 선택·차트](unified-desk.md)
  - [웹에 포함한 외부 라이브러리와 출처](../web/vendor/README.md)
  - [자동매매 상태 읽기와 중지](operation-guide.md)
- [데이터 수집](data/README.md)
  - [KIS](data/kis/README.md)
    - [실시간 시세·지수·호가](data/kis/quotes.md)
    - [종목 목록·일봉·분봉·차트](data/kis/history.md)
    - [잔고·체결·구매력·환율](data/kis/account.md)
  - [SEC](data/sec/README.md)
    - [13F 보고서와 보유 수량 변화](data/sec/13f.md)
    - [연간 재무와 재무 체력 점수](data/sec/financials.md)
  - [DART 공시·재무](data/dart/README.md)
  - [시장 뉴스·종목 기사와 활용 범위](data/news/README.md)
- [전략과 매매](trading/README.md)
  - [장전 후보와 판단](trading/preopen.md) · [미국 구매력](us-selection.md)
  - [전략 작성·백테스트·시그널](trading/rules.md)
  - [주문 경로와 체결 대사](trading/execution.md) · [정지 범위](order-classes.md)
- [자산과 성과](performance/README.md)
  - [계좌·종목 성과](performance/account.md) · [모의 명세](paper-accounting.md) · [HTS 원본 도입 설계](kis-statement-import.md)
  - [판단별 원본·결과와 집단 비교](performance/assessment.md)
  - [평가 재실행과 Airflow](performance/airflow.md)
- [AX와 보고서](ax/README.md)
  - [대화 이력과 조회](ax/chat/README.md) · [지정가·다중 주문과 승인](ax/chat/orders.md)
  - [일정·양식·발행·보관함](ax/reports/README.md)
  - [금융 온톨로지와 근거 추적](ax/evidence/README.md) · [외부 AI와 MCP](ax/evidence/mcp.md)
  - [AI 운영](ax/operations/README.md) · [비용·모델 비교·자동 점검](ax/operations/quality.md)
- [설치와 운영](operations/README.md)
  - [호스트 설치와 키 등록](../ops/README.md) · [로그인·실행기·업데이트](releases.md) · [오류별 복구](operations/windows.md)
  - [DB 격리 복구](recovery.md) · [버전과 공지 규칙](versioning.md) · [변경 이력](../CHANGELOG.md)
- [구현·검증 현황](review/README.md)
  - [설계와 시안 보관함](design-archive.md) · [당시의 관계도](design-graph.md) · [초기 구현 기록](implementation.md)

## 문서를 고칠 때

새 기능의 상위 README에 목적과 진입점을 놓고 상세 문서에는 **어떤 자료를 언제 읽는지 → 어떤 조건으로 처리하는지 → 어디를 누르면 무엇이 보이는지 → 누락·실패 시 어떻게 확인하는지 → 어느 코드와 테스트에서 검증하는지**를 적는다. 화면명과 권한이 바뀌면 [화면표](ui/README.md)도 바꾼다. 버전 공지는 [작성 도구](versioning.md)로 동기화한다.

`npm run docs:check`는 루트에서 도달 가능한 상대 경로와 실제 두 클라이언트의 메뉴·표시 조건을 대조한다. `npm run release:check`는 공지와 버전을 검사한다. 외부 링크의 응답·본문의 사실성·실기기 화면은 별도 확인 대상이다. 과거 결정과 목업은 당시의 자료로 보존한다.
