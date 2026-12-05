# Summar 모델 목록 갱신과 보관함 설정 정리 계획

**첫 배포 범위** — 웹·Confluence, PDF, 회의 요약·다듬기, 커스텀 명령과 대화의 모델 목록을 갱신한다. 기존 선택이 목록에서 빠졌을 때 같은 공급자의 모델로 대체한다. 음성 전사 요청과 결과 처리의 변경은 실제 녹음 검증 이후 별도 작업으로 진행한다.

## 반영된 게이트웨이 목록

- `src/gemini-model-filter.ts`의 모듈 상수에 사용자 제공 9개 ID를 정의했다. 설정된 Gemini 게이트웨이의 웹·회의 요약·커스텀 명령·대화 목록은 이 상수와 기능별 카탈로그의 교집합을 사용한다. 설정을 읽거나 저장할 때는 이 기능들의 기존 Gemini 선택을 강제로 치환하지 않는다. STT는 현재 카탈로그와 기존 게이트웨이 정책을 유지한다.
- `src/model-pricing.json`은 2026-12-03 Google Developer API 표준 요금을 비용 추정에 사용한다. 공개 API에서 3.5 Flash와 3.7 Flash는 각각 3.6 Flash와 3.8 Flash로 라우팅되므로 후속 모델 요금을 이 두 ID의 추정에 사용한다. 게이트웨이 자체 단가는 로그인 후 별도 확인이 필요하다. [공개 요금](https://ai.google.dev/gemini-api/docs/pricing) · [모델 종료 일정](https://ai.google.dev/gemini-api/docs/deprecations)

## 1. 카탈로그

- [x] `src/models.json`에 텍스트·PDF 선택지를 반영한다. 기본값은 `gpt-6-luna`다. 공용 Gemini 대체값 `gemini-3.5-flash-lite`를 마이그레이션 구현 시 `src/gemini-model-filter.ts`의 모듈 상수로 한 번 정의하고 `webModel`, `transcriptSummaryModel`, `customModel`에서 선택할 수 있게 한다. 대화는 `customModel`을 공유한다. PDF는 현재 OpenAI 요청 형식을 사용한다.
- [x] [첫 배포 카탈로그 제안본](2026-11-24-model-retirement/models.json)을 사용한다. 제안본은 현재 `sttModel` 그룹과 기존 카탈로그 형식을 유지한다.
- [x] `models`와 `default`의 형식을 유지한다. 카탈로그에서 빠진 ID는 기능·공급자 기준으로 처리한다. 설정 구조 버전은 2.0.2를 사용한다. `retired_models`, `catalog_version`, `appliedModelCatalogVersion`을 추가하지 않는다. 기존 가격표는 과거 비용 기록에도 사용한다.

## 2. 보관함 설정 이전

- [x] 작은 모델 검증 함수에 카탈로그와 설정을 전달한다. `main.ts`의 `loadSettingsFromFile()`에서 V2 로드 또는 V1→V2 변환 직후 기존 저장 흐름에 연결한다. `web.webModel`, `pdf.pdfModel`, `recording.transcriptSummaryModel`, `custom.command[].model`, `conversation.conversationModel`을 검사한다.
- [x] 해당 기능과 엔드포인트에서 유효한 선택은 유지한다. 목록에서 빠진 OpenAI 모델은 그 기능의 OpenAI 기본값으로, Gemini 모델은 그 기능 목록에 있는 `gemini-3.5-flash-lite`로 대체한다. 공급자를 판별할 수 없거나 호환되는 후보·인증 설정이 없는 경우에는 원래 값을 보존하고 설정 화면에서 재선택 필요 상태를 표시한다. 카탈로그를 읽지 못했거나 기본값이 유효하지 않으면 저장된 선택을 건드리지 않는다.
- [x] 사용자 지정 엔드포인트의 저장값은 유지한다. 제공된 9개 Gemini 모델은 선택지로 노출하며, 해당 서버에서 요청을 확인하기 전에는 자동 대체를 하지 않는다. 공개 OpenAI 주소를 직접 입력한 경우(`https://api.openai.com`, 끝 슬래시 포함)에도 공개 API 정책을 적용한다. 저장값이 비어 실행 시 기본값을 쓰는 커스텀 명령과 대화도 같은 호환성 정책을 거친다. 대상 엔드포인트에 맞는 후보가 없으면 원래 상태를 유지하고 기존 모델 선택 UI에서 재선택을 안내한다.
- [x] 모델·기본값·설정 구조 변경을 한 번에 모아 `PluginSettingsV2.saveSettings()`로 보관함의 `data-v2.json`에 저장한다. V1과 V2가 함께 있으면 유효한 V2를 우선한다. V1만 있으면 V2 저장을 한 번 완료한 후에 V1을 백업한다. V1 변환은 V2를 한 번만 저장한다. 오래된 V2의 구조 변환도 모델 검증 이후 함께 저장한다. 명령 이름, 프롬프트, 단축키 등은 유지한다. 같은 설정을 두 번째 로드하면 모델 정리로 인한 추가 쓰기는 0회다.
- [x] V2가 없을 때와 읽기·파싱에 실패했을 때를 구분한다. 읽기 실패로 초기화한 상태에서는 저장을 차단하거나 초기화를 중단한다. 시작 경로뿐 아니라 설정 화면을 닫는 경우와 다른 설정을 저장할 때도 오류가 난 원본을 덮어쓰지 않는다.

## 3. 중복 기본값 정리

- [x] 모델 선택지와 기본값의 원본은 `src/models.json`으로 통일한다. 설치 카탈로그가 없을 때 사용할 런타임 후보도 같은 JSON에서 가져온다.
- [x] `customcommandhandler.ts`의 실행, `summarsettingtab.ts`의 텍스트·PDF 선택지와 새 명령 생성, `SummarHeader.ts`와 `SummarComposerManager.ts`의 대화 폴백에서 현재 하드코딩을 기존 `getDefaultModel()`과 카탈로그 조회로 바꾼다. `main.ts`의 명령 등록에 있는 미사용 모델 기본값은 제거한다. 모델 ID로 요청 형식을 고르는 전사 분기는 후속 단계에서 다룬다.
- [x] 번들 폴백을 JSON 직접 import로 구현하면 `tsconfig.json`에 JSON 모듈 해석을 추가한다. 통계 테스트 데이터 생성기가 읽는 `model_list.*.models` 구조는 유지한다.
- [x] 최초 설정 화면과 대화 모델 칩에도 보존된 미지원 선택을 표시하고, 사용자가 직접 다시 선택하도록 한다. `refreshModelDropdowns()`는 목록 갱신 시 현재 값을 표시하고 자동 저장을 일으키지 않도록 수정했다. 설정 도우미도 OpenAI 엔드포인트를 변경할 수 있으므로 기존 선택값 보존을 확인한다.
- [x] PDF 카탈로그는 이미 OpenAI 전용이다. 구형·수동 설정에 Gemini ID가 남는 예외를 위해 PDF 실행 초기에 호환 모델인지 검사하고 재선택을 안내한다. 페이지 렌더링과 API 전송 전에 검사하며 저장된 모델값은 유지한다.

## 4. 완료 기준

- [x] Jest에서 유효한 기존 선택 유지, 구형 OpenAI·Gemini의 같은 공급자 내 대체, PDF에서 Gemini 대체 방지, 사용자 지정 엔드포인트·잘못된 카탈로그에서 원본 보존, 두 번째 시작의 추가 저장 0회를 확인한다. V1과 기존 V2의 실제 저장 경로를 포함한다.
- [x] V2 쓰기 실패 시 V1 원본을 유지하고, V1 백업 실패 후 V2 편집과 재시작이 편집값을 보존하는지 확인한다. 구형 V2는 모델 변경이 없어도 구조 변환을 저장한다. 설정 읽기 실패 후 시작이 중단되고 이후 저장 시도도 원본을 덮어쓰지 않는지 검사한다.
- [ ] 실제 Obsidian에서 설정 드롭다운과 대화 모델 칩의 재선택 안내를 확인한다.
- [x] 공개 모델 명세에서 `gpt-6-luna`의 Chat Completions 텍스트·이미지 입력과 `gemini-3.5-flash-lite`의 텍스트 지원을 대조했다. 저장된 Gemini PDF ID로 페이지 렌더링과 API 호출이 시작되지 않음을 Jest에서 확인했다. [OpenAI 모델 명세](https://developers.openai.com/api/docs/models/gpt-6-luna) · [Gemini 모델 명세](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite)
- [ ] 통제된 테스트 엔드포인트에서 PDF 이미지·웹 텍스트·후속 대화·회의 다듬기 요청을 실제로 검증한다. 게이트웨이용 자동 대체는 이 검증 뒤에 활성화 여부를 결정한다.
- [x] 전체 Jest 21개 스위트·289개 테스트, `npm run build` 및 ZIP 검증을 통과했다.
- [x] Obsidian API를 모의한 임시 보관함에서 기존 1.3.5 번들이 로컬 서버로부터 1.3.6 후보의 manifest와 ZIP을 실제 HTTP로 받았다. ZIP 설치 중 설정 파일은 그대로였고, 새 번들의 첫 시작은 한 번 저장, 두 번째 시작은 쓰기 0회였다.
- [x] `system.updateBaseUrl`이 신규 설정 파일에 추가되지 않고 기존 파일에서는 사용자 값이 보존됨을 검증했다. 임시 보관함에서 잘못된 manifest 뒤 기본 출처의 manifest와 ZIP을 받았으며, 버전이 같을 때는 ZIP을 받지 않았다.
- [ ] 실제 Obsidian TestVault에서 같은 ZIP 설치와 재시작 절차를 확인한다.
- [ ] 별도 전사 단계에서 `gemini-3.5-flash-lite`의 SRT 형식·구간 타임스탬프 보정과 `gpt-transcribe`의 multipart 요청·텍스트 응답을 실제 녹음으로 검증한다. 그 뒤에만 전사 선택지와 자동 대체 규칙을 갱신한다.
