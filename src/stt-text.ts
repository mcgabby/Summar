const messages = {
  missingCue: ["Transcription missing · model returned empty text", "전사 누락 · 모델이 빈 결과를 반환함"],
  partialTitle: ["Missing transcription segments", "전사 누락 구간이 있습니다"],
  cueCounts: ["{done} of {total} segments transcribed · {missing} missing", "전체 {total}개 구간 중 {done}개 전사 · {missing}개 누락"],
  missingCount: ["Missing transcription segments · {missing}", "전사 누락 · {missing}개 구간"],
  missingHeading: ["Transcription heading is missing", "전사 본문 제목을 찾을 수 없습니다"],
  choose: ["Select a transcription model", "전사 모델을 선택하세요"],
  missingKey: ["API key is missing", "API 키가 없습니다"],
  noAudio: ["No audio files selected", "선택한 오디오 파일이 없습니다"],
  duplicateNames: ["Audio filenames must be unique in the destination folder", "저장할 폴더에 같은 이름의 오디오 파일이 있습니다"],
  changedEndpoint: ["Transcription connection changed", "전사 중 연결 설정이 변경되었습니다"],
  invalidResponse: ["Invalid transcription response (expected a text field)", "전사 응답 형식 오류 (문자열 text 필드 필요)"],
  empty: ["Empty transcription", "전사 결과가 비어 있습니다"],
  differentAudio: ["Different audio already exists", "같은 이름의 다른 녹음 파일이 있습니다"],
  failedSave: ["Could not save audio file", "오디오 파일을 저장할 수 없습니다"],
  missingTimes: ["Missing transcription timestamps", "전사 결과에 타임스탬프가 없습니다"],
  unorderedTime: ["Transcription start times are out of order", "전사 구간의 시작 시간이 이전 구간보다 빠릅니다"],
  excludedTitle: ["Some segments are excluded from the summary", "요약에서 제외된 전사 구간이 있습니다"],
  unresolvedTime: ["Unresolved timestamp · excluded from summary", "타임스탬프 확인 필요 · 요약 제외"],
  invalidBounds: ["End time is at or before the start · excluded from summary", "종료 시각이 시작보다 빠르거나 같음 · 요약 제외"],
  invalidCount: ["{invalid} invalid time ranges", "시간 범위 오류 {invalid}개"],
  outsideCount: ["{outside} outside audio duration", "파일 길이 초과 {outside}개"],
  outsideAudio: ["Transcription timestamp exceeds the audio duration", "전사 구간의 종료 시간이 파일 길이를 초과합니다"],
  incompleteGemini: ["Gemini returned an incomplete transcription", "Gemini가 전사를 완료하지 못했습니다"],
  invalidTime: ["Invalid transcription timestamp", "전사 결과의 타임스탬프가 올바르지 않습니다"],
  active: ["Transcription already in progress", "이미 전사 중입니다"],
  changedNote: ["Transcription destination has changed", "전사 노트의 내용이 변경되었습니다"]
};

export function sttText(key: keyof typeof messages): string {
  return messages[key][typeof navigator !== "undefined" && navigator.language?.startsWith("ko") ? 1 : 0];
}
