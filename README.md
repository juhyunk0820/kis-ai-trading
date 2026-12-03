# 개인 주식 자동매매 앱 설계

한국투자증권 모의계좌에서 한국·미국 주식의 데이터와 체결 기록을 축적하고 Windows·Android·개인 Lab에서 같은 포트폴리오를 보는 신규 독립 앱의 설계 검토본이다. 첫 화면은 [다섯 가지 시안](design/index.html)에서 비교한다. 실제 주문·시세 접속과 모델 호출은 설계 승인 뒤의 구현 범위다.

- [앱 시작과 전체 흐름도](design/app-flow.html) · [전체 구조 한 장](design/flow-overview.svg) · [Graphify 앱 동선 모델](design/app-flow.json)
- [기능·화면 설계서](design/architecture.html)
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
```

Graphify 클라우드 플러그인에서 새 프로젝트 자체를 검색하려면 추후 이 독립 저장소를 GitHub와 Graphify에 연결하고 인덱스를 생성한다. 현재 계정 플랜에서 문서 인덱싱 대상은 루트 README다. 이 문서는 설계 경로를 보관하며, 실제 코드가 생기면 구현 심벌과 테스트를 그 시점의 커밋에서 별도로 조회한다.
