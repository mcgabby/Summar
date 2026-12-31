import { resolveGenAiConnection, type GenAiOperation } from "./genai-connection";
import { genAiConnectionError, genAiRequestError } from "./genai-text";
import { ensureGeminiProject } from "./setting-helper-config";
import { requestDirectOpenAi } from "./openai-region";
import { sttText } from "./stt-text";
import { SummarDebug, SummarViewContainer, showSettingsTab, SummarRequestUrl } from "./globals";
import SummarPlugin from "./main";
import { IndexedDBManager, TrackedAPIClient } from "./summarailog";
import { SummarAIResponse, SummarAIParam, SummarAIParamType } from "./summarai-types";

export type { SummarAIResponse, SummarAIParamType };
export { SummarAIParam };

export class SummarAI extends SummarViewContainer {
  aiModel: string = '';
  aiProvider: string = '';
  feature: string = '';
  response: SummarAIResponse = { status: 0, json: null, text: '', statsId: '' };
  

  constructor(plugin: SummarPlugin, aiModel: string, feature: string) {
    super(plugin);
    this.aiModel = aiModel;
    this.feature = feature;

    const model = aiModel.toLowerCase().trim();

    if (model.includes('gpt') || 
      model.includes('davinci') || model.includes('curie') ||
      model.startsWith('o3-') || model.startsWith('o1-') ||
      model.includes('babbage') || model.includes('ada') || 
      model.includes('whisper')) {
      this.aiProvider = 'openai';
    } else if (model.includes('gemini') || model.includes('bison') || model.includes('palm')) {
      this.aiProvider = 'gemini';
    } else if (model.includes('claude')) {
      this.aiProvider = 'anthropic';
    } else if (model.includes('azure')) {
      this.aiProvider = 'azure';
    } else if (model.includes('command')) {
      this.aiProvider = 'cohere';
    } else {
      this.aiProvider = 'unknown';
    }
    SummarDebug.log(3, `SummarAI initialized with model: ${this.aiModel}, provider: ${this.aiProvider}`);
  }

  private connection(operation: GenAiOperation) {
    if (this.aiProvider !== "openai" && this.aiProvider !== "gemini") return undefined;
    return resolveGenAiConnection(this.plugin.settingsv2.common, this.aiProvider, operation, this.aiModel);
  }

  get aiKey(): string {
    return this.connection("text")?.key || "";
  }

  private async request(
    operation: GenAiOperation, body: string | ArrayBuffer, contentType: string, throwFlag: boolean
  ) {
    if (this.aiProvider === "gemini") await ensureGeminiProject(this.plugin);
    const connection = this.connection(operation);
    if (!connection?.key) throw new Error(this.connectionError(connection));
    const redact = (text: string) => text.split(connection.key).join("[REDACTED]");
    try {
      const send = (url: string) => SummarRequestUrl(this.plugin, {
        url,
        method: "POST",
        headers: { ...connection.headers, "Content-Type": contentType },
        body,
        throw: throwFlag
      });
      const response = this.aiProvider === "openai" && !connection.usePat
        ? await requestDirectOpenAi(this.plugin, connection.key, connection.url, send)
        : await send(connection.url);
      if (response.status < 400) return response;
      const { status } = response;
      let detail: unknown;
      try {
        detail = response.json?.error?.message;
      } catch {
        detail = undefined;
      }
      const provider = this.aiProvider === "gemini" ? "gemini" : "openai";
      let message: string;
      if (typeof detail === "string" && detail.trim()) {
        const prefix = operation === "transcription" ? `[HTTP ${status}] ` : this.feature === "stt" ? `Gemini HTTP ${status}: ` : "";
        message = prefix + redact(detail);
      } else {
        message = genAiRequestError(status, provider, connection.usePat);
      }
      return { status, text: message, json: { error: { message } } };
    } catch (error) {
      if (error instanceof Error && error.message.includes(connection.key)) {
        throw Object.assign(new Error(redact(error.message)), {
          status: (error as Error & { status?: number }).status
        });
      }
      throw error;
    }
  }

  private connectionError(connection = this.connection("text")): string {
    if (!connection) return `Unsupported provider: ${this.aiProvider}`;
    return genAiConnectionError(this.aiProvider === "gemini" ? "gemini" : "openai", connection.usePat, connection.url);
  }

  hasKey(errDisplay: boolean = false, outputKey: string | null = null, label: string | null = null): boolean {
    if (this.aiKey && this.aiKey.length > 0) {
      return true;
    } else if (errDisplay) {
      if (outputKey && outputKey.length > 0 && label && label.length > 0 ) {
        const errorMessage = this.connectionError();
        this.setOutputRecord(outputKey, label)
        this.updateOutputText(errorMessage);
      }
      const fragment = document.createDocumentFragment();
      const link = document.createElement("a");
      link.textContent = this.connectionError();
      link.href = "#";
      link.style.cursor = "pointer";
      link.style.color = "var(--text-accent)"; // 링크 색상 설정 (옵션)
      link.addEventListener("click", (event) => {
        event.preventDefault(); // 기본 동작 방지
        showSettingsTab(this.plugin, 'common-tab');
      });
      fragment.appendChild(link);
      SummarDebug.Notice(0, fragment, 0);      
    }
    return false
  }

  async complete( messages : (SummarAIParam | {role: string, text: string})[] ): Promise<boolean> {
    if (messages && messages.length > 0) {
      // Convert plain objects to SummarAIParam instances for backward compatibility
      const summarAIMessages = messages.map(message => {
        if (message instanceof SummarAIParam) {
          return message;
        } else {
          return SummarAIParam.from(message);
        }
      });

      if (this.aiProvider === 'openai') {
        const openaiMessages = summarAIMessages.map(message => ({
          role: message.role,
          content: message.text
        }));
        const bodyContent = JSON.stringify({
          model: this.aiModel,
          messages: openaiMessages,
        });
        return await this.completeWithBody(bodyContent);
      } else if (this.aiProvider === 'gemini') {
        const contents = summarAIMessages.map(message => ({
          role: message.role,
          parts: [
            {
              text: message.text
            }
          ]
        }));
        const bodyContent = JSON.stringify({
          contents: contents,
        });
        return await this.completeWithBody(bodyContent);
      }
    }
    return false;
  }

//   async completeWithBody( bodyContent: string | ArrayBuffer, contentType: string = 'application/json', apiUrl?: string ): Promise<boolean> {
  async completeWithBody( bodyContent: string, duration = -1 ): Promise<boolean> {
    try {
      const trackapi = new TrackedAPIClient(this.plugin);

      if ( bodyContent && bodyContent.length > 0 ) {
    //   if (bodyContent && (typeof bodyContent === 'string' ? bodyContent.length > 0 : bodyContent.byteLength > 0)) {
        if (this.aiProvider === 'openai') {
          // SummarDebug.log(1, `SummarAI.complete() - Using OpenAI chat/completion with model: ${this.aiModel}`);
          
        //   const response = await this.completeOpenai(bodyContent, false, contentType, apiUrl);
        const response = await this.completeOpenai(bodyContent, false);
          if (response.json &&
            response.json.choices &&
            response.json.choices.length > 0 &&
            response.json.choices[0].message &&
            response.json.choices[0].message.content
          ) {
            // SummarDebug.log(1, `OpenAI chat/completion response: \n${JSON.stringify(response.json)}`);
            this.response.status = response.status;
            this.response.json = response.json;
            this.response.text = response.json.choices[0].message.content || '';
            //trackapi.logAPICall('openai', this.aiModel, 'chat/completions', this.feature, bodyContent, response.json, true);

            const statsid: string = (await trackapi.logAPICall({ 
              provider: 'openai',
              model: this.aiModel,
              endpoint: 'chat/completions',
              feature: this.feature,
              requestData: bodyContent,
              responseData: response.json,
              duration: duration,
            })) || '';
            this.response.statsId = statsid;
            if (statsid) {
              await trackapi.logConversation(statsid, bodyContent, this.response.text);
            }
            return true;
          } else {
            // SummarDebug.log(1, `OpenAI chat/completion response without content: \n${JSON.stringify(response.json)}`);
            this.response.status = response.status;
            this.response.json = response.json;
            this.response.text = response.json.error ? response.json.error.message : 'No content available';
            // trackapi.logAPICall('openai', this.aiModel, 'chat/completions', this.feature, bodyContent, response.json, false, this.response.text);
            const statsid: string = (await trackapi.logAPICall({
                provider: 'openai',
                model: this.aiModel,
                endpoint: 'chat/completions',
                feature: this.feature,
                requestData: bodyContent,
                responseData: response.json,
                success: false,
                errorMessage: this.response.text,
            })) || '';
            this.response.statsId = statsid;
            if (statsid) {
              await trackapi.logConversation(statsid, bodyContent, this.response.text);
            }
            return false
          }
        }
        else if (this.aiProvider === 'gemini') {
          // SummarDebug.log(1, `SummarAI.complete() - Using Gemini generateContent with model: ${this.aiModel}`);

        //   const response = await this.completeGemini(bodyContent as string, false, contentType);
          const response = await this.completeGemini(bodyContent, false);
          const candidate = response.json?.candidates?.[0];
          const parts = candidate?.content?.parts;
          const transcription = this.feature === "stt";
          const result = transcription && Array.isArray(parts)
            ? parts.filter(part => !part.thought && typeof part.text === "string").map(part => part.text).join("")
            : parts?.[0]?.text;
          const incomplete = transcription && candidate?.finishReason && candidate.finishReason !== "STOP";
          if (result && !incomplete) {
            this.response.status = response.status;
            this.response.json = response.json;
            this.response.text = result;
            const statsid: string = (await trackapi.logAPICall({
              provider: 'gemini',
              model: this.aiModel,
              endpoint: 'generateContent',
              feature: this.feature,
              requestData: bodyContent,
              responseData: response.json,
            })) || '';
            this.response.statsId = statsid;
            if (statsid) {
              await trackapi.logConversation(statsid, this.feature === "stt" ? `[audio] model=${this.aiModel}` : bodyContent, this.response.text);
            }
            return true;
          } else {
            this.response.status = response.status;
            this.response.json = response.json;
            this.response.text = incomplete ? sttText("incompleteGemini") + ": " + candidate.finishReason :
              response.json?.error?.message || 'No content available';
            const statsid: string = (await trackapi.logAPICall({
              provider: 'gemini',
              model: this.aiModel,
              endpoint: 'generateContent',
              feature: this.feature,
              requestData: bodyContent,
              responseData: response.json,
              success: false,
              errorMessage: this.response.text,
            })) || '';
            this.response.statsId = statsid;
            if (statsid) {
              await trackapi.logConversation(statsid, this.feature === "stt" ? `[audio] model=${this.aiModel}` : bodyContent, this.response.text);
            }
            return false
          }
          SummarDebug.log(1, `API responses error: \n${JSON.stringify(response.json)}`);
        }
      }
      throw new Error(`Unsupported provider: ${this.aiProvider}`);
    } catch (error) {
      SummarDebug.error(1, `Error calling ${this.aiProvider} API:`, error);
      throw error;
    }
    return false;
  }

//   async completeWithBody( bodyContent: string | ArrayBuffer, contentType: string = 'application/json', apiUrl?: string ): Promise<boolean> {
  async audioTranscription( bodyContent: ArrayBuffer, contentType: string, duration: number ): Promise<any> {
    try {
      const trackapi = new TrackedAPIClient(this.plugin);

      if (bodyContent && bodyContent.byteLength > 0) {
        if (this.aiProvider === 'openai') {
          SummarDebug.log(1, `SummarAI.audioTranscription() - Using OpenAI audio/transcription with model: ${this.aiModel}, feature: ${this.feature}`);

          const response = await this.request("transcription", bodyContent, contentType, false);
          // JSON 파싱 시도
          let jsonData;
          try {
            jsonData = response.json;
            SummarDebug.log(1, `SummarAI.audioTranscription() response: \n${JSON.stringify(jsonData)}`);
          } catch (error) {
            // JSON 파싱 실패 시 원본 텍스트로 에러 생성
            const errMsg = response.text || 'Empty response';
            const err: any = new Error(`[HTTP ${response.status}] Failed to parse JSON response: ${errMsg.substring(0, 200)}`);
            err.status = response.status;
            err.statusCode = response.status;
            throw err;
          }

          if (response.status >= 400) {
            throw Object.assign(new Error(jsonData.error.message), {
              status: response.status, statusCode: response.status, response: jsonData
            });
          }
          if (response && jsonData) {
            this.response.status = response.status;
            this.response.json = jsonData;

            if (!jsonData.error && typeof jsonData.text === "string" && jsonData.text.trim()) {
              this.response.text = jsonData.text.trim();
              if (jsonData.duration) {
                duration = jsonData.duration;
              }
              const statsid: string = (await trackapi.logAPICall({
                provider: 'openai',
                model: this.aiModel,
                endpoint: 'audio/transcription',
                feature: this.feature,
                requestData: bodyContent,
                responseData: jsonData,
                duration: duration,
              })) || '';
              this.response.statsId = statsid;
              if (statsid) {
                const promptSummary = `[audio] duration=${duration}s, model=${this.aiModel}, feature=${this.feature}`;
                await trackapi.logConversation(statsid, promptSummary, this.response.text);
              }
            }
            else {
              this.response.text = jsonData.error ? jsonData.error.message : 'No content available';
              const statsid: string = (await trackapi.logAPICall({
                provider: 'openai',
                model: this.aiModel,
                endpoint: 'audio/transcription',
                feature: this.feature,
                requestData: bodyContent,
                responseData: jsonData,
                success: false,
                errorMessage: this.response.text,
                duration: duration,
              })) || '';
              this.response.statsId = statsid;
              if (statsid) {
                const promptSummary = `[audio] duration=${duration}s, model=${this.aiModel}, feature=${this.feature}`;
                await trackapi.logConversation(statsid, promptSummary, this.response.text);
              }
            }
          }

          return jsonData;

        }
      }
      throw new Error(`Unsupported provider: ${this.aiProvider}`);
    } catch (error) {
      SummarDebug.error(1, `Error calling ${this.aiProvider} API:`, error);
      throw error;
    }
    return false;
  }

  
  private async completeOpenai(
    bodyContent: string | ArrayBuffer, 
    throwFlag: boolean = true, 
    contentType: string = 'application/json'
  ): Promise<any> {
    try {
      SummarDebug.log(1, `SummarAI.completeOpenai() with model: ${this.aiModel}, feature: ${this.feature}`);
      const response = await this.request("text", bodyContent, contentType, throwFlag);
      SummarDebug.log(1, `SummarAI.completeOpenai() response: \n${JSON.stringify(response.json)}`);

      return response;
    } catch (error) {
      SummarDebug.error(1, "Error fetching data from OpenAI API:", error);
      throw error; // Re-throw the error for higher-level handling
    }
  }

  private async completeGemini(
    bodyContent: string, 
    throwFlag: boolean = true, 
    contentType: string = 'application/json' 
  ): Promise<any> {
    try {
      SummarDebug.log(1, `SummarAI.completeGemini() with model: ${this.aiModel}, feature: ${this.feature}`);
      const response = await this.request("text", bodyContent, contentType, throwFlag);
      SummarDebug.log(1, `SummarAI.completeGemini() response: \n${JSON.stringify(response.json)}`);
      return response;
    } catch (error) {
      SummarDebug.error(1, "Error fetching data from Gemini API:", error);
      throw error; // Re-throw the error for higher-level handling
    }
  }

}
