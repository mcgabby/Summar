# Summar 모델 종료 대응과 시작 시 설정 이전 계획

**목표** — 공식적으로 종료됐거나 종료·자동 전환 일정이 발표된 ID를 선택 목록에서 제외하고, 기존 보관함을 처음 열 때 해당 선택만 같은 공급자의 후속 모델로 옮긴다.

**구현 환경** — TypeScript, Obsidian Vault Adapter, JSON, Jest. 실행 시점에 공급자 API를 조회하지 않는다. 배포물에 들어 있는 선택 목록과 이전 규칙으로 오프라인에서도 같은 결과를 만든다.

## 1. 카탈로그와 이전 규칙

2026-11-24 작업 트리의 `src/models.json`에는 중복 제외 18개 ID가 있다. 아래 표의 앞 여덟 행이 제거할 15개 ID 전체다. 마지막 두 행은 이전 배포본·대체값에서 저장될 수 있는 ID다. 이전의 중간 단계까지 이미 종료된 경우 최종 목적지로 한 번에 옮긴다.

| 기존 ID | 권장 목적지 | 근거 |
|---|---|---|
| `o1-mini` | `gpt-5.6-terra` | 공식 후속 `o4-mini`도 종료되어 그 후속을 사용 |
| `o3-mini`, `gpt-5.2-chat-latest` | `gpt-5.6-sol` | 이미 종료 |
| `gemini-2.0-flash` | `gemini-3.6-flash` | 2026-06-01 종료 |
| `gemini-2.5-flash` | `gemini-3.5-flash-lite` | 2026-12-01부터 새 모델로 라우팅·과금 |
| `gpt-5`, `gpt-5-mini`, `gpt-5-nano` | 각각 `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-luna` | 2026-12-11 종료 예정 |
| `gpt-4o`, `gpt-4.1`, `gpt-4.1-mini` | `gpt-6-luna` | 2027-01-14 종료 예정 |
| `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe` | `gpt-transcribe` | 2027-02-26 종료 예정. 파일 전사 요청과 출력 변경은 3단계에서 처리 |
| `gpt-5.1` | `gpt-6-sol` | 2027-04-01 종료 예정 |
| `gemini-3-pro-preview`, `gemini-2.5-pro` | 각각 `gemini-3.1-pro-preview`, `gemini-3.8-flash` | 과거 카탈로그 및 Gemini 엔드포인트 허용 목록 대응 |
| `gpt-4o-mini`, `o4-mini` | 각각 `gpt-6-luna`, `gpt-5.6-terra` | 이전 UI 대체값과 종료된 중간 후속 모델 대응 |

`gpt-5.2`, `gemini-3.1-pro-preview`, `gemini-3-flash-preview`는 유지한다. GPT-5.2의 EU 데이터 레지던시와 특정 서비스 등급에 한정된 종료 공지는 일반 모델 전체에 적용되지 않는다. 두 Gemini 프리뷰에는 종료일이 발표되지 않았다. 확인 자료: [OpenAI 종료 일정](https://developers.openai.com/api/docs/deprecations), [Google 종료 일정](https://ai.google.dev/gemini-api/docs/deprecations).

- [ ] `src/models.json`의 다섯 카테고리에서 제거 ID를 목적지로 치환·중복 제거한다. 역사적 목적지도 해당 기능에서 지원할 때 선택 가능하게 한다. 웹·PDF·자동 요약·사용자 정의 명령 기본값은 `gpt-6-luna`, 전사는 `gpt-transcribe`로 한다. 대화는 기존처럼 사용자 정의 명령 카테고리의 모델 목록을 공유한다.
- [ ] 같은 JSON에 별도 `retired_models` 매핑을 둔다. `models`에는 활성 선택지만 노출한다. 과거 배포본에 노출된 ID와 공식 문서에 명시된 날짜 고정 별칭은 확인한 문자열만 명시한다. 가격표의 구형 ID는 과거 사용 기록 계산에 쓰인다.
- [ ] 카탈로그 테스트에서 카테고리별 기본값·목적지가 활성 목록에 있고 가격표에도 있는지 검증한다. 제거 ID가 활성 목록에 남거나 목적지가 다시 이전 대상으로 지정되면 실패시킨다.

## 2. 시작 시 기존 설정 이전

- [ ] `src/modelmigration.ts`에 카탈로그 정책과 저장된 설정을 받는 함수를 추가한다. `web.webModel`, `pdf.pdfModel`, `recording.sttModel`, `recording.transcriptSummaryModel`, `conversation.conversationModel`, `custom.command[].model`을 순회하고, 표에 정확히 일치하며 목적지가 해당 카테고리에서 유효한 경우에만 치환한다. 활성 ID와 표에 없는 사용자 지정 ID는 보존한다. 빈 값에는 해당 기능의 기존 기본값 적용 시점에 새 기본값을 넣는다.
- [ ] 전사 프롬프트는 **실제로 저장된** 새 ID의 비어 있지 않은 값, 이전에 선택된 ID의 사용자 값, 배포 기본값 순으로 선택한다. 삭제된 모델의 프롬프트 키는 보관한다. 여러 기존 ID가 같은 모델로 합쳐져도 다른 모델의 프롬프트로 덮어쓰지 않는다. V1 단일 전사 프롬프트는 V1의 실제 선택 ID와 함께 넘긴다. 현재 변환기는 해당 문자열을 고정된 `gpt-4o-transcribe` 키로 옮기므로 이 순서가 중요하다.
- [ ] `src/pluginsettingsv2.ts`와 `src/main.ts`에서 경로를 합친다. **카탈로그 검증 → V1 변환 또는 기존 V2 구조 마이그레이션 → 사용자 모델·프롬프트 이전 → 누락 기본값 채우기 → 변경분 한 번 저장 → 명령·뷰 등록** 순서다. `loadPromptsFromFile()`에서 미리 넣은 기본값과 사용자가 저장한 값을 구분한다. V1 성공 분기의 조기 반환, V2 구버전의 중간 저장, 로드·저장 시 Gemini 치환 모두 이 순서를 우회하지 않도록 한다.
- [ ] 모델 정책은 설정 구조 버전과 독립적으로 매 시작 때 멱등 적용한다. 버전 2.0.2 보관함이나 나중에 복원된 예전 설정도 처리된다. 선택값과 적용 버전이 모두 같으면 쓰기는 0회다. 선택값이 이미 유효해도 최초 완료 시에는 적용 버전을 한 번 기록한다. 카탈로그 누락·파싱 실패·목적지 누락 시 영향받는 선택을 보존한다. 설정 읽기·쓰기 오류를 새 설치로 오인해 원본을 기본값으로 덮어쓰지 않는다. V1 백업 이름 변경은 V2 저장 성공 후 수행한다.
- [ ] 사용자 지정 엔드포인트에는 공개 API의 지원 목록을 추정 적용하지 않는다. 해당 엔드포인트에 확인된 후속 ID가 있을 때만 자동 변경한다. 없으면 원래 값을 보존하고 해당 기능 설정에 재선택이 필요함을 표시한다. 퇴역 ID는 새 선택지에 넣지 않는다. 특히 현재 `sanitizeGeminiModels()`와 `getAllModelKeyValues()`가 구형 2.5 두 개만 허용하는 조건을 같은 정책으로 통합한다. OpenAI 사용자 지정 엔드포인트에도 같은 원칙을 적용한다.

## 3. 요청 형식과 UI를 같은 릴리스에 반영

- [ ] `src/audiohandler.ts`의 파일 전사 요청에서 `gpt-transcribe`의 `languages[]`, `keywords[]`, `prompt`를 공식 multipart 계약에 맞춰 구성한다. 단어 목록의 금지 문자와 길이 제한을 고려하고, 단일 `language`와 Whisper 전용 `verbose_json`은 보내지 않는다. 일반 전사 텍스트도 다음 요약 단계에 전달되는지 확인한다. Whisper의 구간 타임스탬프에 의존하던 사용자는 결과 형식이 달라지므로 이전 안내에 명시한다. 기존 Gemini 전사의 SRT·구간 오프셋 경로는 유지한다. [OpenAI 전사 형식](https://developers.openai.com/api/docs/guides/speech-to-text)
- [ ] `src/main.ts`, `src/customcommandhandler.ts`, `src/summarsettingtab.ts`, `src/view/SummarHeader.ts`, `src/view/SummarComposerManager.ts`에 남은 선택지·명령 생성·대화 시작의 모델 대체값을 공통 카테고리 기본값으로 교체한다. 초기 로드 실패 시에는 번들에 포함된 동일 카탈로그를 기본으로 사용한다. 설정 화면의 전사 프롬프트 편집 조건과 `src/prompts.json`에도 새 전사 ID를 반영한다.
- [ ] API 요청 테스트는 실제 핸들러가 만든 요청 본문을 캡처한다. PDF는 페이지 이미지 입력, 웹·요약·사용자 정의 명령·후속 대화는 Chat Completions 또는 Gemini generateContent, Gemini 전사는 인라인 오디오와 SRT 후처리를 확인한다. 모델 지원 여부와 사용 계정의 프록시 지원 여부는 별도 조건이다.

## 4. 완료 기준

- [ ] `tests/unit/model-migration.test.ts`에 신규 설치, V1, V2 2.0.0/2.0.1, 현행 2.0.2, 프록시, 누락 카탈로그, 혼합 명령과 프롬프트 충돌 사례를 추가한다. 실제 V2 설정 관리자를 인메모리 Vault Adapter로 두 번 시작해 첫 시작의 저장값과 두 번째 시작의 추가 쓰기 0회를 확인한다. 저장 실패 후 재시도, V1 원본 보존, 변경 전후 비모델 필드의 동등성도 검사한다.
- [ ] 현재 Meeting_2026을 본뜬 비식별 fixture에서는 웹·PDF 각 1개와 명령 6개만 변경된다. 기존 자동 전사·자동 요약·대화, 명령 이름과 순서·프롬프트·단축키·후처리 옵션은 같아야 한다. 실제 보관함 대신 임시 테스트 보관함으로 검증한다.
- [ ] `npm run prebuild`, `npm test -- --runInBand`, `npm run build`를 실행하고 ZIP 속 카탈로그·프롬프트·가격표를 확인한다. 이전 실행에서 실패한 Calendar·Confluence·PDF 스위트와 새 회귀를 구분한다. TestVault에서 플러그인 재시작 → 설정 UI → 실제 명령이 선택하는 모델까지 확인한다. 실서비스 계정·프록시 호출을 수행한 경우에만 그 환경에서의 성공을 보고한다.

## 5. 버전 기록과 원격 업데이트 시험

[첫 배포의 전체 models.json 제안본](2026-11-24-model-retirement/models.json)은 실제 소스와 분리한 검토용 파일이다. 기존 다섯 카테고리와 `models` 객체 형식을 유지한다. 추가할 필드는 `catalog_version`과 누적 `retired_models`다.

| 위치 | 제안 값 | 책임 |
|---|---|---|
| `src/manifest.json`의 `version` | 1.3.5 → 1.4.0 (제안) | 플러그인 배포 버전. 빌드가 ZIP 안팎에 같은 manifest를 넣고 CI가 이 값으로 태그를 만든다. |
| `src/models.json`의 `catalog_version` | 기존 파일은 0으로 간주, 첫 정책은 정수 1 | 선택 목록·기본값·이전 규칙을 바꾸면 다음 정수로 올린다. 가격표만 바뀔 때는 유지한다. |
| 보관함의 `data-v2.json` 최상위 `appliedModelCatalogVersion` | 없음 → 1 | 모든 대상 필드를 평가하고 해당 버전을 끝까지 적용한 뒤 변경된 선택·프롬프트와 같은 저장에 기록한다. 신규 설치도 최초 설정 저장에 포함한다. |
| `data-v2.json`의 `schemaVersion` | 2.0.2 | 현재 설정 구조 마이그레이션용이다. 선택적인 카탈로그 완료 필드 추가만으로 이 번호를 올릴 필요는 없다. |

- [ ] `PluginSettingsV2`의 초기화·로드·직렬화에 완료 번호를 반영한다. 0에서 3으로 건너뛰는 경우에도 누적 규칙은 최종 활성 ID를 가리킨다. 같은 버전이라도 동기화로 복원된 퇴역 ID가 있으면 다시 처리한다. 저장 실패 또는 프록시 목적지 미확정 시 완료 번호를 올리지 않는다. 처리할 수 있는 값만 저장하고 다음 시작에 남은 값만 재검사한다. 보관함의 완료 번호가 번들보다 크면 과거 규칙 적용이나 번호 하향을 건너뛴다. 현재 버전의 편집 전후 카탈로그가 달라졌으면 번호 증가가 필요한지도 릴리스 검증에 포함한다.
- [ ] 배포 순서는 원격 manifest 확인 → ZIP 다운로드 → ZIP 내부 plugin ID와 버전이 원격 manifest와 일치하는지 확인 → 설치 → 다시 로드 → 새 코드의 설정 마이그레이션이다. 설치할 ZIP에 `data.json` 또는 `data-v2.json`이 포함되지 않는지 검사한다. 자동 업데이트는 현재 설치 완료 알림의 링크로 재시작하고 수동 강제 업데이트는 설치 직후 재시작한다.
- [ ] 플러그인 업데이터는 시작 시 읽은 보관함 설정 `data-v2.json`의 `system.updateBaseUrl`에서 manifest와 ZIP의 기본 경로를 결정한다. 필드가 없거나 비었으면 상수 `SUMMAR_UPDATE_BASE_URL`의 운영 GitHub 경로를 사용한다. 수동·자동 경로에 같은 규칙을 사용하고 사용자 지정 경로에서는 운영 릴리스 노트 조회를 생략한다. Jest에서 구형 설정·사용자 지정 경로·끝 슬래시와 두 요청 주소를 확인한다.
- [ ] 원격 경로 E2E는 격리된 TestVault에 URL 설정 읽기를 지원하는 구버전 빌드를 설치하고 기존 `data-v2.json`의 `system.updateBaseUrl`에 `http://127.0.0.1:8765/`를 지정한다. 후보를 `npm run build`한 후 `python3 -m http.server 8765 --bind 127.0.0.1 --directory dist`로 제공하고, 구버전을 다시 로드해 업데이트를 확인한다. 구버전과 후보는 원격 버전 비교가 가능한 서로 다른 manifest 버전을 사용한다.
- [ ] 성공 조건은 서버에서 두 GET을 관찰하고, 재시작 전까지 구형 설정이 보존되며, 재시작 후 설치 manifest가 1.4.0-rc.1, 보관함 완료 번호가 1, 예상한 8개 선택값만 이전되는 것이다. 다시 시작하면 추가 쓰기는 없다. 원격 manifest와 ZIP 버전이 불일치하는 경우 및 설정 저장 실패 시에는 완료 번호가 증가하지 않아야 한다.
