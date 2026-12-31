import { resolveGenAiConnection, type GenAiProvider } from "./genai-connection";
import { genAiConnectionError } from "./genai-text";
import { ensureGeminiProject } from "./setting-helper-config";
import { markEmptyCaptions } from "./gemini-transcript";
import { missingCue, inspectCues, partialWarning, transcriptionHeading } from "./partial-transcript";
import { removeEmptyDirectory } from "./remove-empty-directory";
import { sttText } from "./stt-text";
import { TFile, TFolder, normalizePath, RequestUrlParam } from "obsidian";
import SummarPlugin from "./main";
import { SummarDebug, SummarRequestUrl, SummarViewContainer, showSettingsTab, getAvailableFilePath, sanitizeFileName } from "./globals";
import { SummarAI } from "./summarai";
import { EmptyTranscriptionError, processInOrder, TranscriptionJob, transcriptionErrorMessage } from "./transcription-job";
import { decodeSpeech, segmentationVersion, speechRanges, fileCueValidator, formatCue, validateSrt, waveChunk } from "./stt-segments";
import { openAiSttModel } from "./stt-models";

type SttOptions = { model: string; language: string; prompt: string; vocabulary: string; endpoint: string };
type SourceFile = { file: File; fileName: string };

export class AudioHandler extends SummarViewContainer {

	constructor(plugin: SummarPlugin) {
		super(plugin);
	}

	async prepareTranscription() {
		const model = this.plugin.settingsv2.recording.sttModel;
		if (!model) throw new Error(sttText("choose"));
		const provider = this.sttProvider(model);
		try {
			if (provider === "gemini") await ensureGeminiProject(this.plugin);
			if (model !== this.plugin.settingsv2.recording.sttModel) throw new Error(sttText("changedEndpoint"));
			const connection = this.sttConnection(model);
			if (!connection.key) throw new Error(genAiConnectionError(provider, connection.usePat, connection.url));
			return { options: this.sttOptions(), connection };
		} catch (error) {
			SummarDebug.Notice(0, error.message);
			throw error;
		}
	}

	async sendAudioData(files: FileList | File[], givenFolderPath: string = ""): Promise<{ transcriptedText: string, newFilePath: string }> {
		const { options, connection } = await this.prepareTranscription();
		const checkConnection = () => {
			const current = this.sttConnection(options.model);
			if (current.cacheId !== connection.cacheId || current.key !== connection.key || current.url !== connection.url) {
				throw new Error(sttText("changedEndpoint"));
			}
		};
		const sortedFiles = Array.from(files).filter(isAudioFile).sort((a, b) =>
			(a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name));
		if (!sortedFiles.length) throw new Error(sttText("noAudio"));
		if (new Set(sortedFiles.map(file => file.name)).size !== sortedFiles.length) {
			throw new Error(sttText("duplicateNames"));
		}
		const job = await TranscriptionJob.open(this.plugin.app.vault.adapter,
			this.plugin.PLUGIN_DIR + "/stt-jobs", givenFolderPath ? "vault:" + givenFolderPath : "upload:" + this.plugin.settingsv2.recording.recordingDir,
			sortedFiles, [segmentationVersion, options]);
		try {
			this.initOutputRecord("transcript");
			this.startTimer();
			this.updateOutputText(sortedFiles.map(file => file.name).join("\n"));
			return await this.processAudioFiles(sortedFiles, givenFolderPath, options, job, checkConnection);
		} catch (error) {
			this.updateOutputText(String(error));
			throw error;
		} finally {
			job.close();
			this.stopTimer();
		}
	}

	private sttOptions(): SttOptions {
		const { recording } = this.plugin.settingsv2;
		const model = recording.sttModel || this.plugin.getDefaultModel("sttModel");
		return { model, language: recording.recordingLanguage || "", prompt: recording.sttPrompt[model] || this.plugin.defaultPrompts?.sttPrompt[model] || "",
			vocabulary: recording.customVocabulary || "",
			endpoint: this.sttConnection(model).cacheId };
	}

	private sttProvider(model: string): GenAiProvider {
		if (/google/i.test(model)) return "google-speech";
		return /gemini/i.test(model) ? "gemini" : "openai";
	}

	private sttConnection(model: string) {
		return resolveGenAiConnection(this.plugin.settingsv2.common, this.sttProvider(model), "transcription", model);
	}

	private async processAudioFiles(sortedFiles: File[], givenFolderPath: string, options: SttOptions, job: TranscriptionJob, checkConnection: () => void) {
		let audioList = "";
		// Calculate the common folder path
		let folderPath = "";
		let noteFilePath = "";
		let originalFolderPath = ""; // 원본 폴더 경로 저장
		
		if (!givenFolderPath || givenFolderPath.length===0) {
			if (sortedFiles.length === 1) {
				folderPath  = sanitizeFileName(sortedFiles[0].name.substring(0,sortedFiles[0].name.lastIndexOf('.')) || sortedFiles[0].name);
				originalFolderPath = folderPath;
				noteFilePath = normalizePath(`${this.plugin.settingsv2.recording.recordingDir}`);
				SummarDebug.log(1, `sendAudioData - only one file`)
			} else {
				folderPath = sanitizeFileName(getCommonFolderPath(sortedFiles));
				originalFolderPath = folderPath;
				SummarDebug.log(1, `sendAudioData - Detected folder path: ${folderPath}`); // Debug log
				noteFilePath = normalizePath(`${this.plugin.settingsv2.recording.recordingDir}/${folderPath}`);
			}
		} else {
			noteFilePath = givenFolderPath;
			const match = givenFolderPath.match(/[^\/]+$/);
			folderPath = match ? sanitizeFileName(match[0]) : sanitizeFileName(noteFilePath);
			originalFolderPath = folderPath;
			SummarDebug.log(1, `sendAudioData - Given folder path: ${folderPath}`); // Debug log
		}

		SummarDebug.log(1, `sendAudioData - noteFilePath: ${noteFilePath}`);
		SummarDebug.log(1, `Number of sorted files: ${sortedFiles.length}`);

		const filesToSave: SourceFile[] = sortedFiles.map(file => ({ file, fileName: file.name }));
		if (!givenFolderPath) {
			for (const file of sortedFiles) {
				await this.checkExistingAudio(normalizePath(noteFilePath + "/" + file.name), file);
			}
		}
		const limit = options.model === openAiSttModel ? 1 : 2;
		const texts = await processInOrder(sortedFiles, limit, async (file, index) => {
			try {
				checkConnection();
				return await job.remember("file-" + index, () => this.transcribeFile(file, index, options, job, checkConnection));
			} catch (error) {
				throw new Error(file.name + ": " + transcriptionErrorMessage(error));
			}
		});
		checkConnection();
		const transcriptedText = texts.map((text, index) => `----- [${sortedFiles[index].name}] ------\n${text}`).join("\n");

		// 미팅 정보가 있는지 확인하고 가져오기 (폴더명 변경 가능성 때문에 baseFilePath는 나중에 계산)
		let meetingInfoContent = "";
		const meetingInfoPath = normalizePath(`${noteFilePath}/${folderPath} meeting-info.md`);
		SummarDebug.log(1, `Checking for meeting info at: ${meetingInfoPath}`);
		SummarDebug.log(1, `Calendar handler available: ${!!this.plugin.calendarHandler}`);
		SummarDebug.log(1, `Audio files count: ${filesToSave.length}`);
		
		try {
			const meetingInfoExists = await this.plugin.app.vault.adapter.exists(meetingInfoPath);
			if (meetingInfoExists) {
				meetingInfoContent = await this.plugin.app.vault.adapter.read(meetingInfoPath);
				SummarDebug.log(1, `Meeting info found and loaded from: ${meetingInfoPath}`);
				
				// 기존 meeting-info가 있어도 다중 파일의 경우 폴더명이 캘린더 기반으로 변경되었는지 확인
				if (filesToSave.length > 1) {
					const audioFiles = filesToSave.map(f => f.file);
					
					// 먼저 저장된 이벤트 메타데이터를 확인
					let event = await this.loadEventMetadata(originalFolderPath);
					
					// 메타데이터가 없으면 오디오 파일을 기반으로 이벤트 찾기
					if (!event) {
						event = await this.plugin.calendarHandler?.findEventFromAudioFiles(audioFiles);
					}
					
					if (event) {
						const safeMeetingTitle = event.safeMeetingTitle || sanitizeFileName(event.title);
						// 폴더명에 미팅 제목이 포함되어 있지 않으면 폴더명 업데이트
						if (!originalFolderPath.includes(safeMeetingTitle)) {
							SummarDebug.log(1, `Updating folder for existing meeting-info with calendar event: ${event.title}`);
							const { updatedNoteFilePath, updatedFolderPath } = await this.updateFolderWithMeetingTitle(
								meetingInfoContent,
								audioFiles,
								originalFolderPath,
								noteFilePath,
								folderPath,
								givenFolderPath, job
							);
							noteFilePath = updatedNoteFilePath;
							folderPath = updatedFolderPath;
						}
					}
				}
			} else {
				SummarDebug.log(1, `No existing meeting-info.md found, attempting to generate from audio files`);
				
				// 캘린더 이벤트에서 미팅 정보 찾기
				const audioFiles = filesToSave.map(f => f.file);
				meetingInfoContent = await this.findMeetingInfoFromAudioFiles(audioFiles);
				
				if (meetingInfoContent) {
					// 다중 파일의 경우 폴더명 업데이트
					if (filesToSave.length > 1) {
						const { updatedNoteFilePath, updatedFolderPath } = await this.updateFolderWithMeetingTitle(
							meetingInfoContent,
							audioFiles,
							originalFolderPath,
							noteFilePath,
							folderPath,
							givenFolderPath, job
						);
						noteFilePath = updatedNoteFilePath;
						folderPath = updatedFolderPath;
					}
					
					// 미팅 정보 저장
					await this.saveMeetingInfo(meetingInfoContent, noteFilePath, folderPath);
				}
			}
		} catch (error) {
			SummarDebug.log(1, `Error loading meeting info from: ${meetingInfoPath}`, error);
		}

		// 폴더명 변경이 완료된 후 실제 파일들 저장 및 audioList 생성
		await this.plugin.app.vault.adapter.mkdir(noteFilePath);
		for (const fileInfo of filesToSave) {
			const audioFilePath = normalizePath(`${noteFilePath}/${fileInfo.fileName}`);
			SummarDebug.log(1, `audioFilePath: ${audioFilePath}`);

			// Check if the file already exists
			const fileExists = await this.plugin.app.vault.adapter.exists(audioFilePath);
			if (!fileExists) {
				const fileContent = await fileInfo.file.arrayBuffer();

				try {
					await this.plugin.app.vault.adapter.writeBinary(audioFilePath, fileContent);
					SummarDebug.log(1, `File saved at: ${audioFilePath}`);
				} catch (error) {
					throw new Error(`${sttText("failedSave")} ${audioFilePath}: ${error}`);
				}
			} else {
				if (!givenFolderPath) {
					await this.checkExistingAudio(audioFilePath, fileInfo.file);
				}
			}

			audioList += `![[${audioFilePath}]]\n`;
			SummarDebug.log(1, `audioList: ${audioList}`);
		}

		// 폴더명 변경이 완료된 후 baseFilePath 계산
		const baseFilePath = normalizePath(`${noteFilePath}/${folderPath}`);

		const selectPath = () => getAvailableFilePath(baseFilePath, " transcript.md", this.plugin);

		// 미팅 정보를 포함한 transcription 내용 생성
		let transcriptionContent = "";
		if (meetingInfoContent) {
			transcriptionContent = `${meetingInfoContent}\n\n---\n\n## 🎵 Audio Files\n${audioList}\n${transcriptionHeading}\n${transcriptedText}`;
		} else {
			// 미팅 정보를 찾지 못한 경우 안내 메시지 추가
			const noMeetingInfo = `## 📋 Meeting Information\n\n⚠️ **No calendar event found for this recording time**\n\nThis transcription was created without associated calendar information. You can manually add meeting details if needed.\n\n---\n\n`;
			transcriptionContent = `${noMeetingInfo}## 🎵 Audio Files\n${audioList}\n${transcriptionHeading}\n${transcriptedText}`;
		}

		const cues = inspectCues(transcriptedText);
		const partial = cues.missing > 0 || cues.outside > 0 || cues.invalid > 0;
		if (partial) transcriptionContent = partialWarning(cues.missing, cues.total, cues.outside, cues.invalid) + transcriptionContent;

		const newFilePath = await job.saveNote(selectPath, transcriptionContent, (path, text) => this.plugin.app.vault.create(path, text));

		this.pushOutputPrompt(options.prompt);
		this.updateOutputText(transcriptionContent, true);
		this.setNewNoteName(newFilePath);
		
		// summary가 활성화되어 있지 않으면 transcript 파일을 열기
		// summary가 활성화되어 있으면 나중에 summary나 refined 파일이 열릴 예정이므로 transcript는 열지 않음
		if (!this.plugin.settingsv2.recording.saveTranscriptAndRefineToNewNote) {
			await this.plugin.app.workspace.openLinkText(
				normalizePath(newFilePath),
				"",
				true
			);
		}
		this.foldOutput(true);
		
		// Daily Notes에 전사 완료 링크 추가 (녹음 날짜 기준)
		const recordingDate = this.extractRecordingDateFromPath(folderPath, filesToSave, noteFilePath);
		await this.plugin.dailyNotesHandler.addMeetingLinkToDailyNote(newFilePath, 'transcript', recordingDate);
		
		try {
			await job.cleanup();
		} catch (error) {
			// The note is durable. Cleanup must not prevent its caller from summarizing it.
			SummarDebug.warn(0, "Could not clean up the completed transcription job", error);
		}
		const summarySource = partial ? transcriptionContent : transcriptedText;
		return { transcriptedText: texts.some(text => text.trim()) ? summarySource : "", newFilePath };

		// Helper function to calculate the common folder path
		function getCommonFolderPath(files: File[]): string {
			// Extract full paths (webkitRelativePath includes folder structure)
			const paths = files.map((file) => (file as any).webkitRelativePath || file.name);

			if (paths.length === 0) {
				return ""; // No files provided
			}

			// Split paths into components and find the common prefix
			const splitPaths = paths.map((path) => path.split("/"));
			const commonParts: string[] = [];

			for (let i = 0; i < splitPaths[0].length; i++) {
				const part = splitPaths[0][i];
				if (splitPaths.every((segments) => segments[i] === part)) {
					commonParts.push(part);
				} else {
					break;
				}
			}
			return commonParts.join("/");
		}

	}

	private async checkExistingAudio(path: string, file: File) {
		const adapter = this.plugin.app.vault.adapter;
		if (!await adapter.exists(path)) return;
		const existing = new Uint8Array(await adapter.readBinary(path));
		const selected = new Uint8Array(await file.arrayBuffer());
		if (existing.length !== selected.length || !existing.every((byte, i) => byte === selected[i])) {
			throw new Error(sttText("differentAudio") + ": " + path);
		}
	}

	private async transcribeFile(
		file: File, index: number, options: SttOptions, job: TranscriptionJob, checkConnection = () => {}
	) {
		if (options.model === openAiSttModel) {
			const { samples, rate } = await decodeSpeech(file);
			const ranges = await job.remember("ranges-" + index + "-" + rate + "-" + samples.length, async () => speechRanges(samples, rate));
			const validate = fileCueValidator(samples.length / rate);
			return job.transcribe(index + "-" + rate + "-" + samples.length, ranges.map(range => {
				const cue = validate(range.start / rate * 1000, range.end / rate * 1000);
				return { label: cue.label, run: async () => {
					if (cue.exclusion) return formatCue(cue, "");
					const bounded = { start: range.start, end: Math.min(range.end, samples.length) };
					const part = await this.buildMultipartFormData(waveChunk(samples, bounded, rate), "speech.wav", "audio/wav", options);
					checkConnection();
					const response = await this.callWhisperTranscription(part.body, part.contentType, (bounded.end - bounded.start) / rate, options.model);
					if (response?.error) throw new Error(response.error.message || sttText("invalidResponse"));
					if (typeof response?.text !== "string") throw new Error(sttText("invalidResponse"));
					if (!response.text.trim()) throw new EmptyTranscriptionError();
					return formatCue(cue, response.text) + "\n";
				} };
			}));
		}
		return job.transcribe(index, [{ label: file.name, run: async () => {
			const duration = await getAudioDurationFromBlob(file, file.name);
			checkConnection();
			if (/gemini|google/i.test(options.model)) {
				const { base64, mimeType } = await this.readFileAsBase64(file);
				checkConnection();
				if (options.model.includes("google")) {
					const encodings: Record<string, string> = { webm: "WEBM_OPUS", mp3: "MP3", wav: "LINEAR16", ogg: "OGG_OPUS", m4a: "MP4" };
					return await this.callGoogleTranscription(base64, encodings[file.name.split(".").pop()!.toLowerCase()]) || "";
				}
				const text = await this.callGeminiTranscription(base64, mimeType, duration, options) || "";
				return markEmptyCaptions(text, missingCue);
			}
			const part = await this.buildMultipartFormData(file, file.name, file.type, options);
			checkConnection();
			const result = await this.callWhisperTranscription(part.body, part.contentType, duration, options.model);
			if (!result?.segments?.length) {
				const text = result?.text || "";
				return hasTimestampLines(text) ? validateSrt(text, duration) : text;
			}
			const validate = fileCueValidator(duration);
			return result.segments.map((segment: { start: number; end: number; text: string }) => {
				if (typeof segment.start !== "number" || typeof segment.end !== "number" || typeof segment.text !== "string") {
					throw new Error(sttText("invalidResponse"));
				}
				return formatCue(validate(segment.start * 1000, segment.end * 1000), segment.text) + "\n";
			}).join("");
		} }]);
	}

	// Check if the file is an audio or webm file
	isAudioOrWebmFile(file: TFile): boolean {
		const audioExtensions = ["mp3", "wav", "flac", "m4a", "ogg", "webm"];
		const extension = file.extension?.toLowerCase();
		return audioExtensions.includes(extension);
	}

	// Check if the folder contains any audio or webm files
	folderContainsAudioOrWebm(folder: TFolder): boolean {
		const files = this.plugin.app.vault.getFiles();
		return files.some(
			(file) =>
				file.parent !== null && // Ensure file.parent is not null
				file.parent.path === folder.path &&
				this.isAudioOrWebmFile(file)
		);
	}

	mapLanguageToWhisperCode(lang: string): string {
		const map: Record<string, string> = {
		  // BCP-47 전체 코드 → Whisper 언어 코드
		  "ko-KR": "ko",
		  "ja-JP": "ja",
		  "en-US": "en",
		  "en-GB": "en",
		  "zh-CN": "zh",
		  "zh-TW": "zh",
		  "fr-FR": "fr",
		  "de-DE": "de",
		  "es-ES": "es",
		  "pt-PT": "pt",
		  "pt-BR": "pt",
		  "vi-VN": "vi", 
		  "th-TH": "th", 
		  
		  "ko": "ko",
		  "ja": "ja",
		  "en": "en",
		  "zh": "zh",
		  "fr": "fr",
		  "de": "de",
		  "es": "es",
		  "pt": "pt",
		  "vi": "vi",
		  "th": "th",
		};
	  
		const normalized = lang.trim().toLowerCase();
		return map[normalized.split("-")[0]] ?? "ko";
	}

	async buildMultipartFormData(blob: Blob, fileName: string, fileType: string, options = this.sttOptions()): Promise<{ body: Blob, contentType: string }> {
		const encoder = new TextEncoder();
		const boundary = "----SummarFormBoundary" + Math.random().toString(16).slice(2);
		const CRLF = "\r\n";

		const bodyParts: BlobPart[] = [];

		function addField(name: string, value: string) {
			bodyParts.push(
				encoder.encode(`--${boundary}${CRLF}`),
				encoder.encode(`Content-Disposition: form-data; name="${name}"${CRLF}${CRLF}`),
				encoder.encode(`${value}${CRLF}`)
			);
		}

		function addFileField(name: string, filename: string, type: string, content: ArrayBuffer) {
			bodyParts.push(
				encoder.encode(`--${boundary}${CRLF}`),
				encoder.encode(`Content-Disposition: form-data; name="${name}"; filename="${filename}"${CRLF}`),
				encoder.encode(`Content-Type: ${type}${CRLF}${CRLF}`),
				content,
				encoder.encode(CRLF)
			);
		}


		addField("model", options.model);
		const modern = options.model === openAiSttModel;
		if (options.language) addField(modern ? "languages[]" : "language", this.mapLanguageToWhisperCode(options.language));
		addField("response_format", options.model === "whisper-1" ? "verbose_json" : "json");
		let prompt = options.model === "whisper-1" ? "" : options.prompt;
		if (modern) {
			for (const word of vocabularyTerms(options.vocabulary)) addField("keywords[]", word);
		} else if (options.vocabulary) {
			prompt += options.model === "whisper-1" ? options.vocabulary :
				"\n\nWhen transcribing, make sure to recognize and spell the following terms correctly: " + options.vocabulary;
		}
		if (prompt) addField("prompt", prompt);

		const arrayBuffer = await blob.arrayBuffer();
		addFileField("file", fileName, fileType, arrayBuffer);

		bodyParts.push(encoder.encode(`--${boundary}--${CRLF}`));

		return {
			body: new Blob(bodyParts, { type: `multipart/form-data; boundary=${boundary}` }),
			contentType: `multipart/form-data; boundary=${boundary}`
		};
	}

	async callWhisperTranscription(requestbody: Blob, contentType: string, duration: number, sttModel = this.sttOptions().model): Promise<any> {
		const summarai = new SummarAI(this.plugin, sttModel, 'stt');
		if (!summarai.hasKey(true, this.outputRecord.key, this.outputRecord.label as string)) throw new Error(sttText("missingKey"));

		
		const json = await summarai.audioTranscription((await requestbody.arrayBuffer() as ArrayBuffer), contentType, duration);
		return json;
    }

	////////////////////////////
	async readFileAsBase64(file: File): Promise<{ base64:string; mimeType: string }> {
		const arrayBuffer = await file.arrayBuffer();
		const uint8Array = new Uint8Array(arrayBuffer);
		const mimeType = file.type || detectMimeType(uint8Array);

		let binary = '';
		uint8Array.forEach(byte => binary += String.fromCharCode(byte));
		return { base64: btoa(binary), mimeType };

		function detectMimeType(data: Uint8Array): string {
			// MIME type signatures for common audio formats
			const signatures: { [key: string]: string } = {
				'4944330': 'audio/mpeg',              // MP3 - ID3v2
				'fff': 'audio/mpeg',                 // MP3 - No ID3 or ID3v1
				'52494646': 'audio/wav',             // WAV - RIFF
				'4f676753': 'audio/ogg',             // OGG
				'667479704d3441': 'audio/m4a',       // M4A
				'1a45dfa3': 'audio/webm'            // WEBM
			};
			
			// convert first 12 bytes to hex
			let hex = '';
			for (let i = 0; i < Math.min(12, data.length); i++) {
				let h = data[i].toString(16);
				hex += h.length === 1 ? '0' + h : h;
			}
			
			// match signature
			for (const [signature, mime] of Object.entries(signatures)) {
				if (hex.startsWith(signature)) {
					return mime;
				}
			}
			
			// default MIME type
			return file.name.toLowerCase().endsWith('.m4a') ? 'audio/mp4' : 'application/octet-stream';
		}
	}

	GoogleApiKeyAlert() {
		const fragment = document.createDocumentFragment();
		// const message1 = document.createElement("span");
		// message1.textContent = "To publish your notes to Confluence, " +
		// 	"please specify the Parent Page where the content will be saved. \n";
		// fragment.appendChild(message1);

		// 링크 생성 및 스타일링
		const link = document.createElement("a");
		link.textContent = "Google API key is missing. Please add your API key in the settings.";
		link.href = "#";
		link.style.cursor = "pointer";
		link.style.color = "var(--text-accent)"; // 링크 색상 설정 (옵션)
		link.addEventListener("click", (event) => {
			event.preventDefault(); // 기본 동작 방지
			showSettingsTab(this.plugin, 'common-tab');
		});
		fragment.appendChild(link);
		SummarDebug.Notice(0, fragment, 0);
		
		// SummarDebug.Notice(0, "Please set Confluence Parent Page URL, Space Key, and ID in the settings.",0);
		return;	
	}

	async callGoogleTranscription(audioBase64: string, encoding: string): Promise<string | null> {
		const connection = resolveGenAiConnection(this.plugin.settingsv2.common, "google-speech", "transcription");
		if (!connection.key) {
		  SummarDebug.Notice(1, "Google API key is missing. Please add your API key in the settings.");
		  this.GoogleApiKeyAlert();
		  return null;
		}
	
		const request: RequestUrlParam = {	
		  url: connection.url,
		  method: "POST",
		  headers: {
			...connection.headers,
			"Content-Type": "application/json",
		  },
		  body: JSON.stringify({
			config: {
			  encoding: encoding,
			//   sampleRateHertz: 16000,
			  languageCode: "ko-KR",
			},
			audio: {
			  content: audioBase64,
			},
		  }),
		};
	
		try {
		  const response = await SummarRequestUrl(this.plugin, request);
		  const results = response.json.results;
		  if (results && results.length > 0) {
			SummarDebug.log(1, `Google Speech-to-Text API response: ${JSON.stringify(results)}`);
			return results.map((r: any) => r.alternatives[0].transcript).join("\n");
		  } else {
			const errorMessage = response.json.error?.message || "Unknown error";
			if (errorMessage) {
				SummarDebug.Notice(1, `Google Speech-to-Text API error: ${errorMessage}`);
				throw new Error(`Google Speech-to-Text API error: ${errorMessage}`);
			} else {
				SummarDebug.Notice(1, "No transcription results found.");	
			}
			return "";
		  }
		} catch (error) {
		  SummarDebug.Notice(1, "Error calling Google Speech-to-Text API:", error);
		  return null;
		}
	}
	
	async callGeminiTranscription(base64: string, mimeType: string, duration: number, options = this.sttOptions()): Promise<string | null> {
		const sttModel = options.model;
		const summarai = new SummarAI(this.plugin, sttModel, 'stt');
		if (!summarai.hasKey(true, this.outputRecord.key, this.outputRecord.label as string)) return '';			

		// sttModel에 따라 적절한 prompt 선택
		let systemInstruction = "";
		if (options.prompt) {
			systemInstruction = options.prompt;
		} else {
			// fallback to default instruction
			systemInstruction = `You are an expert in audio-to-text transcription.\n\n1. Accurately transcribe the provided audio content into text.\n2. You MUST output the transcription in SRT (SubRip Text) format only.\n3. Split each subtitle entry into segments of 2-3 seconds.\n4. Follow this strict SRT format for every output:\n   - ommit Sequential number\n   - Start time --> End time (in 00:00:00.000 --> 00:00:00.000 format)\n   - Text content\n   - Blank line (to separate from next entry)\n\n5. Include appropriate punctuation and paragraphing according to the language's grammar and context.\n6. Indicate non-verbal sounds, music, or sound effects in brackets, such as [noise], [music], [applause], etc.\n7. If multiple speakers are present, clearly indicate speaker changes (e.g., "Speaker 1: Hello").\n\nYour response must contain ONLY the SRT format transcript with no additional explanation or text.`;
		}
		
		if (options.language) {
			systemInstruction += ` The input language is ${this.mapLanguageToWhisperCode(options.language)}.`;
		}

		if (options.vocabulary) {
			systemInstruction += `\nWhen transcribing, ` + 
								 `make sure to recognize and spell the following terms correctly: ` +
								 `${vocabularyTerms(options.vocabulary).join(", ")}.\n`;
		}

		try {
			const bodyContent = JSON.stringify({
				contents: [
					{
						role: "user",
						parts: [
							{ text: systemInstruction },
							{
								inlineData: {
									mimeType: mimeType,
									data: base64
								}
							}
						]
					}
				],
			});

			const completed = await summarai.completeWithBody(bodyContent, duration);
			const status = summarai.response.status;
			const result = summarai.response.text;


			if (status === 200 && !completed) throw new Error(result || sttText("invalidResponse"));
			if (status !== 200) {
				throw Object.assign(new Error(result), { status });
			}

			if (result && result.length > 0) {
				if (typeof result === 'string') {
					return result;
				} else {
					throw new Error('Gemini API returned non-string result');
				}
			} else {
				throw new Error('candidates not found in the response');
			}
		} catch (error) {
			SummarDebug.error(1, "Error calling Gemini API:", error);
			throw error;
		}
	}




	/**
	 * 오디오 파일들로부터 캘린더 이벤트를 찾고 미팅 정보를 생성합니다.
	 */
	private async findMeetingInfoFromAudioFiles(audioFiles: File[]): Promise<string> {
		if (!this.plugin.calendarHandler || audioFiles.length === 0) {
			return "";
		}

		SummarDebug.log(1, `Searching calendar events for ${audioFiles.length} audio files`);
		SummarDebug.log(1, `Audio file names: ${audioFiles.map(f => f.name).join(', ')}`);
		
		// 먼저 첫 번째 파일의 폴더에서 저장된 이벤트 메타데이터를 확인
		const firstFile = audioFiles[0];
		const firstFilePath = firstFile.name;
		const folderPath = firstFilePath.substring(0, firstFilePath.lastIndexOf('/'));
		
		let event = await this.loadEventMetadata(folderPath);
		
		// 메타데이터가 없으면 오디오 파일을 기반으로 이벤트 찾기
		if (!event) {
			event = await this.plugin.calendarHandler.findEventFromAudioFiles(audioFiles);
		}
		
		if (event) {
			SummarDebug.log(1, `Calendar event found: ${event.title}`);
			return this.plugin.calendarHandler.formatEventInfo(event);
		} else {
			SummarDebug.log(1, `No calendar event found for audio files`);
			return "";
		}
	}

	/**
	 * 저장된 이벤트 메타데이터를 로드합니다.
	 */
	private async loadEventMetadata(folderPath: string): Promise<any> {
		try {
			const metadataPath = normalizePath(folderPath + '/event-metadata.json');
			const file = this.plugin.app.vault.getAbstractFileByPath(metadataPath);
			if (file) {
				const content = await this.plugin.app.vault.read(file as any);
				const metadata = JSON.parse(content);
				SummarDebug.log(1, `Loaded event metadata from: ${metadataPath}`);
				return metadata;
			}
		} catch (error) {
			SummarDebug.log(2, `Failed to load event metadata from: ${folderPath}`, error);
		}
		return null;
	}

	/**
	 * 다중 파일의 경우 캘린더 이벤트를 기반으로 폴더명을 업데이트합니다.
	 */
	private async updateFolderWithMeetingTitle(
		meetingInfo: string,
		audioFiles: File[],
		originalFolderPath: string,
		noteFilePath: string,
		folderPath: string,
		givenFolderPath: string, job: TranscriptionJob
	): Promise<{ updatedNoteFilePath: string; updatedFolderPath: string }> {
		
		if (!meetingInfo || audioFiles.length <= 1) {
			return { updatedNoteFilePath: noteFilePath, updatedFolderPath: folderPath };
		}

		// 먼저 저장된 이벤트 메타데이터를 확인
		let event = await this.loadEventMetadata(originalFolderPath);
		
		// 메타데이터가 없으면 오디오 파일을 기반으로 이벤트 찾기
		if (!event) {
			event = await this.plugin.calendarHandler?.findEventFromAudioFiles(audioFiles);
		}
		
		if (!event) {
			return { updatedNoteFilePath: noteFilePath, updatedFolderPath: folderPath };
		}

		// 메타데이터에 저장된 safeMeetingTitle이 있으면 사용, 없으면 현재 제목으로 생성
		const safeMeetingTitle = event.safeMeetingTitle || sanitizeFileName(event.title);
		
		// 미팅 제목이 폴더명에 포함되어 있지 않으면 폴더명을 업데이트
		if (originalFolderPath.includes(safeMeetingTitle)) {
			SummarDebug.log(1, `Folder already contains meeting title: ${safeMeetingTitle}`);
			return { updatedNoteFilePath: noteFilePath, updatedFolderPath: folderPath };
		}

		// 기존 폴더명에서 미팅 제목 부분을 제거하고 새로운 미팅 제목으로 교체
		// 패턴: YYMMDD-HHMMSS_기존미팅제목 -> YYMMDD-HHMMSS_새미팅제목
		const timestampPattern = /^(\d{6}-\d{6})/;
		const timestampMatch = originalFolderPath.match(timestampPattern);
		
		let newFolderPath: string;
		if (timestampMatch) {
			// 타임스탬프 부분만 유지하고 새로운 미팅 제목 추가
			const timestamp = timestampMatch[1];
			newFolderPath = `${timestamp}_${safeMeetingTitle}`;
			SummarDebug.log(1, `Replacing folder name: ${originalFolderPath} -> ${newFolderPath} (preserving timestamp: ${timestamp})`);
		} else {
			// 타임스탬프가 없는 경우 기존 방식 사용
			newFolderPath = `${originalFolderPath}_${safeMeetingTitle}`;
			SummarDebug.log(1, `Appending to folder name: ${originalFolderPath} -> ${newFolderPath}`);
		}
		
		let newNoteFilePath = "";
		
		if (!givenFolderPath || givenFolderPath.length === 0) {
			newNoteFilePath = normalizePath(`${this.plugin.settingsv2.recording.recordingDir}/${newFolderPath}`);
		} else {
			newNoteFilePath = givenFolderPath.replace(originalFolderPath, newFolderPath);
		}
		
		SummarDebug.log(1, `Updating folder path from '${folderPath}' to '${newFolderPath}' based on calendar event`);

		// Calendar naming must not merge unrelated recordings or move the vault root.
		if (!noteFilePath || noteFilePath === "/" || await this.plugin.app.vault.adapter.exists(newNoteFilePath)) {
			return { updatedNoteFilePath: noteFilePath, updatedFolderPath: folderPath };
		}
		// 폴더 이름 변경 및 파일 이동
		await job.rememberScope("vault:" + newNoteFilePath);
		await this.moveFolderAndFiles(noteFilePath, newNoteFilePath);
		
		return { updatedNoteFilePath: newNoteFilePath, updatedFolderPath: newFolderPath };
	}

	/**
	 * 기존 폴더의 파일들을 새 폴더로 이동합니다.
	 */
	private async moveFolderAndFiles(oldPath: string, newPath: string): Promise<void> {
		try {
			// 기존 폴더가 존재하면 새 폴더로 이름 변경
			if (await this.plugin.app.vault.adapter.exists(oldPath)) {
				// 새 폴더 생성
				await this.plugin.app.vault.adapter.mkdir(newPath);
				
				// 기존 파일들을 새 폴더로 이동
				const existingFiles = await this.plugin.app.vault.adapter.list(oldPath);
				const movePromises: Promise<void>[] = [];
				
				for (const filePath of existingFiles.files) {
					const fileName = filePath.split('/').pop();
					if (fileName) {
						const oldFilePath = filePath;
						const newFilePath = normalizePath(`${newPath}/${fileName}`);
						
						// 안전한 파일 이동: 복사 성공 확인 후 삭제
						movePromises.push(
							(async () => {
								try {
									const fileContent = await this.plugin.app.vault.adapter.readBinary(oldFilePath);
									await this.plugin.app.vault.adapter.writeBinary(newFilePath, fileContent);
									
									// 복사가 성공했는지 확인
									const copyExists = await this.plugin.app.vault.adapter.exists(newFilePath);
									if (copyExists) {
										await this.plugin.app.vault.adapter.remove(oldFilePath);
										SummarDebug.log(1, `Moved file from ${oldFilePath} to ${newFilePath}`);
									} else {
										SummarDebug.error(1, `Failed to copy file to ${newFilePath}, keeping original`);
									}
								} catch (error) {
									SummarDebug.error(1, `Error moving file ${oldFilePath}:`, error);
								}
							})()
						);
					}
				}
				
				// 모든 파일 이동이 완료될 때까지 대기
				await Promise.all(movePromises);
				
				// 기존 폴더가 비어있으면 삭제
				const remainingFiles = await this.plugin.app.vault.adapter.list(oldPath);
				if (remainingFiles.files.length === 0 && remainingFiles.folders.length === 0) {
					await removeEmptyDirectory(this.plugin.app.vault.adapter, oldPath);
					SummarDebug.log(1, `Removed empty folder: ${oldPath}`);
				}
			}
		} catch (error) {
			SummarDebug.log(1, `Failed to move folder: ${error}`);
		}
	}

	/**
	 * 미팅 정보를 파일로 저장합니다.
	 */
	private async saveMeetingInfo(meetingInfo: string, noteFilePath: string, folderPath: string): Promise<void> {
		if (!meetingInfo) return;

		const meetingInfoPath = normalizePath(`${noteFilePath}/${folderPath} meeting-info.md`);
		try {
			await this.plugin.app.vault.adapter.mkdir(noteFilePath);
			await this.plugin.app.vault.adapter.write(meetingInfoPath, meetingInfo);
			SummarDebug.log(1, `Meeting info saved to: ${meetingInfoPath}`);
		} catch (error) {
			SummarDebug.log(1, `Failed to save meeting info: ${error}`);
		}
	}

	/**
	 * 폴더 경로나 오디오 파일들에서 녹음 날짜를 추출합니다.
	 */
	private extractRecordingDateFromPath(folderPath: string, filesToSave: { file: File; fileName: string; }[], noteFilePath?: string): Date | undefined {
		try {
			SummarDebug.log(2, `Extracting recording date from folderPath: ${folderPath}, noteFilePath: ${noteFilePath || 'N/A'}`);
			
			// 0. 전체 파일 경로(noteFilePath)에서 먼저 날짜 추출 시도
			if (noteFilePath) {
				const fullPathDateMatch = noteFilePath.match(/(\d{4})-(\d{2})-(\d{2})|(\d{4})(\d{2})(\d{2})|(\d{4})\.(\d{2})\.(\d{2})|(\d{2})(\d{2})(\d{2})/);
				if (fullPathDateMatch) {
					const date = this.parseDateFromMatch(fullPathDateMatch);
					if (date) {
						SummarDebug.log(2, `Extracted recording date from full path: ${date.toISOString().split('T')[0]}`);
						return date;
					}
				}
			}
			
			// 1. 폴더 경로에서 날짜 추출 시도
			const folderDateMatch = folderPath.match(/(\d{4})-(\d{2})-(\d{2})|(\d{4})(\d{2})(\d{2})|(\d{4})\.(\d{2})\.(\d{2})|(\d{2})(\d{2})(\d{2})/);
			if (folderDateMatch) {
				const date = this.parseDateFromMatch(folderDateMatch);
				if (date) {
					SummarDebug.log(2, `Extracted recording date from folder path: ${date.toISOString().split('T')[0]}`);
					return date;
				}
			}

			// 2. 파일명에서 날짜 추출 시도
			for (const fileInfo of filesToSave) {
				const fileName = fileInfo.fileName;
				const fileNameDateMatch = fileName.match(/(\d{4})-(\d{2})-(\d{2})|(\d{4})(\d{2})(\d{2})|(\d{2})(\d{2})(\d{2})/);
				if (fileNameDateMatch) {
					const date = this.parseDateFromMatch(fileNameDateMatch);
					if (date) {
						SummarDebug.log(2, `Extracted recording date from file name: ${date.toISOString().split('T')[0]}`);
						return date;
					}
				}
			}

			// 3. 파일 수정 시간을 사용 (최후의 수단)
			if (filesToSave.length > 0) {
				const file = filesToSave[0].file;
				if (file.lastModified) {
					const date = new Date(file.lastModified);
					SummarDebug.log(2, `Using file modification date: ${date.toISOString().split('T')[0]}`);
					return date;
				}
			}

			SummarDebug.log(2, `Could not extract recording date from path: ${folderPath}`);
			return undefined;
		} catch (error) {
			SummarDebug.log(2, `Error extracting recording date:`, error);
			return undefined;
		}
	}
	
	/**
	 * 정규식 매치 결과에서 날짜를 파싱합니다.
	 */
	private parseDateFromMatch(match: RegExpMatchArray): Date | null {
		let year: number | undefined, month: number | undefined, day: number | undefined;
		
		if (match[1]) { // YYYY-MM-DD
			year = parseInt(match[1], 10);
			month = parseInt(match[2], 10) - 1;
			day = parseInt(match[3], 10);
		} else if (match[4]) { // YYYYMMDD
			year = parseInt(match[4], 10);
			month = parseInt(match[5], 10) - 1;
			day = parseInt(match[6], 10);
		} else if (match[7]) { // YYYY.MM.DD
			year = parseInt(match[7], 10);
			month = parseInt(match[8], 10) - 1;
			day = parseInt(match[9], 10);
		} else if (match[10]) { // YYMMDD (2자리 년도)
			const shortYear = parseInt(match[10], 10);
			// 2자리 년도를 4자리로 변환 (20년대는 2020년대, 그 외는 19년대로 가정)
			year = shortYear >= 0 && shortYear <= 30 ? 2000 + shortYear : 1900 + shortYear;
			month = parseInt(match[11], 10) - 1;
			day = parseInt(match[12], 10);
		}
		
		if (year !== undefined && month !== undefined && day !== undefined) {
			const date = new Date(year, month, day);
			if (date.getFullYear() === year && date.getMonth() === month && date.getDate() === day) {
				return date;
			}
		}
		
		return null;
	}
}

// Helper functions
function vocabularyTerms(vocabulary: string): string[] {
	return [...new Set(vocabulary.split(/[,\n]/).map(word => word.trim()).filter(Boolean))];
}

function isAudioFile(file: File): boolean {
	const audioExtensions = ['.mp3', '.wav', '.webm', '.ogg', '.m4a'];
	const fileName = file.name.toLowerCase();
	return audioExtensions.some(ext => fileName.endsWith(ext)) || file.type.startsWith('audio/');
}

function hasTimestampLines(text: string): boolean {
  return /^\s*\[?\s*\d+:[\d:.,]+\s*-->/m.test(text);
}

async function getAudioDurationFromBlob(blob: Blob, fileName: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    audio.preload = "metadata";

    const url = URL.createObjectURL(blob);
    audio.onloadedmetadata = () => {
        URL.revokeObjectURL(url);
		if (audio.duration === Infinity || isNaN(audio.duration)) {
			const match = fileName.match(/summar_audio_[^_]+_(\d+)ms\./);
			if (match && match[1]) {
				resolve(parseInt(match[1], 10)/1000); // milliseconds to seconds
			} else {
				resolve(0); // fallback to 0 if duration cannot be determined
			}
			return;
		}
		else {
			resolve(audio.duration); // duration in seconds
		}
    };
    audio.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Failed to load audio metadata")); };
    audio.src = url;
  });
}
