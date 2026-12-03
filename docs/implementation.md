# 데스크톱 구현과 검증

대상은 신규 비공개 저장소 `juhyunk0820/kis-ai-trading`의 Windows React Native 앱, 홈 서버 API와 본인 전용 웹이다. Windows 첫 화면은 운용 데스크다. 모바일 제작은 후속 범위다. 서버는 Node.js 26.14.0 LTS 및 PostgreSQL을 사용한다.

샘플(fixture), KIS 모의(paper), 실전(live)은 각각 별도 계좌 환경이다. 샘플은 고정 합성 데이터를 사용하며 KIS·OpenAI 계정에 접속하지 않는다. 사용자는 6단계 검증 후에만 홈 서버에 자격을 등록한다. 실전은 별도 사용자 활성화와 구체 주문 검토가 필요하다. 개발/운영 배포는 계좌 종류와 독립적이다.

운용 화면에는 평가액, 평가 기준 시각, 후보·미체결, 시세 종류와 자료 누락을 표시한다. AX는 평가·과거 판단·주문 원장을 조회한다. 채팅의 응답은 주문 경로에 보내지 않는다.

## 단계별 검토

| 단계 | 구현 | 확인 방법 |
|---|---|---|
| 1 | 데스크톱 우선·단일 오너·신규 비공개 저장소와 3가지 계좌 환경 | 설계 흐름, 자격 등록 시점 및 실전 승인 경로 대조 |
| 2 | Node.js 26.14.0, PostgreSQL, 별도 Docker Compose, Windows 네이티브 | Windows Release와 Hermes 번들 생성, 개발용 합성 로그인, 로그아웃 후 익명 요청 401 |
| 3 | KIS 토큰 갱신, 국내·미국 마스터·시세·잔고·일봉·거래소 달력 | KIS 응답 재현, 종목 마스터 공개 ZIP 실조회, DST·특별 개장 및 자료 누락 테스트 |
| 4 | 장전 AI 후보, 주문 의도 저장, 가용 수량·시간 검사, 누적 체결 대사 | 격리 PostgreSQL에서 동시 요청 2건에 송신 1건, 부분체결 재생, 송신 응답 유실 후 후속 주문 보류 |
| 5 | 운용 데스크, 개인 웹, 조회형 AX, 즉시·예약·마감 평가서 | Windows·브라우저 합성 로그인과 메뉴, AX·보고서 적재, 대시보드 변경 구독 확인 |
| 6 | 개발·운영 DB와 자격 분리, 재시작 복구, Windows 빌드와 Docker 배포 | `ops/Verify-Stage6.ps1`과 GitHub의 Windows desktop·Trading server 실행 결과로 각각 확인 |

## 키 등록과 접속

[운영 절차](../ops/README.md)에서 6단계 검증, 보호된 로컬 자격 등록, 배포 설치와 복구 명령을 확인한다. 키는 홈 서버의 마스킹된 PowerShell 입력으로 받는다. GitHub Actions는 키 없이 합성 계좌로 빌드한다.

```powershell
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider Owner
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider KIS
./ops/Register-Credentials.ps1 -Deployment production -Mode paper -Provider OpenAI
./ops/Stack.ps1 -Deployment production -Mode paper -Action reload
```

모의 운용을 시작하려면 운영 모의 서버에 오너 로그인 후 **운용 재개**를 선택한다. 주문 전 장전 후보, 데이터 시각, 매수가능수량을 확인한다. 라이브 환경은 별도 자격 등록·활성화·개별 주문 승인을 거친다. 오너 로그인은 기기에서 만료될 수 있으며 데이터 수집과 서버 작업은 계속된다.

## 자료 범위

KRX·NYSE 운영 달력은 2026~2027년을 포함한다. 2027년 한국 첫 개장 및 수능 당일의 미확정 운영시간과 지원 범위 밖 날짜에는 주문을 보류한다. 거래소 공지에 맞춰 달력을 교체하는 절차는 운영 문서에 있다. 국내·미국 보통주 일봉을 장외에 순환 수집하고 확보한 데이터로 보유 종목 우선, 등락 폭 순 최대 40개를 모델에 전달한다. 동시 시세 구독 한도와 모의 API 조회 제한에 따라 대상 전 종목의 틱을 한꺼번에 수신할 수 없다.

모의 API가 통합 원화 순자산, 달러 예수금, 적용 환율을 제공하지 않는 경우 해당 값과 통합 수익률은 자료 대기로 표시한다. 수익률은 현금흐름을 기말 기준으로 조정한 구간별 수익률을 연결하며 미확인 입출금 구간에서는 계산을 보류한다. 일부 매매비용이나 증권사 외부 거래 원가가 확인되지 않는 경우 실현손익은 비용 전 또는 미확인으로 표시한다.

KIS 자격 및 계좌번호는 홈 서버에서만 사용한다. 모델에는 개인 포트폴리오 요약, 거래 수량, 파생 지표와 공개 뉴스 제목 등이 전달된다. 일별 평가서와 대화 이력은 해당 계좌 환경의 PostgreSQL에 저장된다.

이 홈 서버는 Tailscale Serve의 새 HTTPS 9444 포트를 운영 모의계좌에 연결한다. Tailscale DNS를 사용하는 기기에서 [개인 대시보드](https://juhkang-lab.tail85afb5.ts.net:9444/)를 연다. 홈 서버 자체에서는 [운영 모의 주소](http://127.0.0.1:18776/)로 접속할 수 있다. 이 PC는 Tailscale DNS 수락을 꺼둔 상태라 일반 DNS로는 같은 호스트명이 기존 Funnel 주소로 해석된다. 새 포트는 Tailnet 주소에서만 응답한다. 기존 443·8443 Funnel 설정은 별개다.
