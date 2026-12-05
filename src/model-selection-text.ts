export function modelSelectionText(): { choose: string; unavailable: string; pdf: string } {
  if (navigator.language.startsWith("ko")) {
    return {
      choose: "모델을 선택하세요",
      unavailable: "다른 모델을 선택하세요",
      pdf: "PDF 설정에서 OpenAI 모델을 선택하세요."
    };
  }
  return {
    choose: "Select a model",
    unavailable: "Select another model",
    pdf: "Select an OpenAI model in PDF settings."
  };
}
