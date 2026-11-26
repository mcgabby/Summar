---
name: summar-token-cost
description: Summar용 model-pricing.json을 공식 단가로 구성하거나, 모델별 입력·출력 토큰 또는 전사 시간으로 예상 비용 JSON을 계산할 때 사용한다.
---

# Summar token cost

Choose the output the user asked for: a pricing catalog, a usage estimate, or both. Run the bundled helper with Python 3. Paths below assume the skill directory as the working directory.

## Build the catalog

Read the target project's `src/model-pricing.json`, `src/models.json` and the cost functions in `src/summarailog.ts` to confirm the consumer contract. Use the requested date, currency and service tier. Summar currently estimates standard paid USD rates. For current prices verify exact model IDs, input modality, rates and effective dates against [OpenAI pricing](https://developers.openai.com/api/docs/pricing) and [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing). An explicitly supplied rate can be used with its stated provenance.

Prepare a scratch JSON object with the following shape. The example identifiers and rates are illustrative.

```json
{
  "_meta": {"asOf": "2026-01-01", "currency": "USD", "basis": "Example rates", "sources": []},
  "openai": {
    "example-text": {"inputPerM": 1, "outputPerM": 4},
    "example-transcribe": {"inputPerMinute": 0.006}
  },
  "gemini": {
    "example-flash": {"inputPerM": 0.5, "outputPerM": 3, "audioPerM": 1},
    "example-pro": {
      "under200k": {"inputPerM": 2, "outputPerM": 12},
      "over200k": {"inputPerM": 4, "outputPerM": 18}
    }
  }
}
```

Run `python3 scripts/pricing.py catalog rates.json` to print normalized JSON. For an existing catalog merge only verified model rows, keep historical IDs needed for old usage, and update metadata to reflect actual coverage and sources. Keep the candidate separate until its JSON parses and every requested/selectable ID and required billing unit is accounted for. Do not advertise a new pricing entry as a selectable model. If a price is unknown, report the missing rate instead of substituting zero. Include future announced rates only when applicable to the requested date.

## Estimate usage

Run `python3 scripts/pricing.py estimate catalog.json gemini example-pro --input 100000 --output 1000` to get an itemized JSON estimate in USD. The sample total is 0.212. For Gemini STT add `--audio` to price prompt tokens as audio. For OpenAI transcription pass `--seconds 3600` instead of token counts. Decimal strings in the estimate preserve precision. Sum multiple calls individually so that each request uses its own tier, including summary refinement.

Gemini selects the higher tier only above 200,000 input tokens and applies it to the entire request. Test 200,000 and 200,001 when updating tiered prices. The current Summar runtime uses the prompt and candidate token counts and a single input rate per call. Disclose any material difference from provider billing, such as cached inputs, hidden thinking tokens, mixed modalities, OpenAI long-context pricing or tool charges. Report the calculation basis, as-of date and missing usage separately.
