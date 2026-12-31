import { resolveGenAiConnection, type GenAiProvider } from "./genai-connection";
import { genAiConnectionError } from "./genai-text";
import { TFile, TFolder, normalizePath, RequestUrlParam } from "obsidian";
import SummarPlugin from "./main";
import { SummarDebug, SummarRequestUrl, SummarViewContainer, showSettingsTab, getAvailableFilePath, sanitizeFileName } from "./globals";
import { SummarAI } from "./summarai";
import { get } from "http";

export class AudioHandler extends SummarViewContainer {
	private sttPrompt: string ='';

	constructor(plugin: SummarPlugin) {
		super(plugin);
	}

	async sendAudioData(files: FileList | File[], givenFolderPath: string = ""): Promise<{ transcriptedText: string, newFilePath: string }> {
		// Only show the audio files that will actually be sent
		const fileArray = Array.from(files);
		const audioFiles = fileArray.filter(file =>
			file.type.startsWith("audio/") ||
			file.name.toLowerCase().endsWith(".mp3") ||
			file.name.toLowerCase().endsWith(".wav") ||
			file.name.toLowerCase().endsWith(".ogg") ||
			file.name.toLowerCase().endsWith(".m4a") ||
			file.name.toLowerCase().endsWith(".webm")
		);
		const fileNames = audioFiles.map(f => (f as any).webkitRelativePath || f.name).join("\n");
		this.initOutputRecord("transcript");

		this.updateOutputText(`Audio files to be sent:\n${fileNames}\n\nConverting audio to text using [${this.plugin.settingsv2.recording.sttModel}] ...`);

		let audioList = "";
		let transcriptedText = "";

		const { sttModel } = this.plugin.settingsv2.recording;
		const connection = this.sttConnection(sttModel);
		if (!connection.key) {
			SummarDebug.Notice(0, genAiConnectionError(this.sttProvider(sttModel), connection.usePat, connection.url));
			return { transcriptedText: "", newFilePath: "" };
		}

		// Convert FileList to an array
		const fileArray2 = Array.from(files);

		// Sort files by their relative path (webkitRelativePath if available, otherwise file name)
		const sortedFiles = fileArray2.sort((a, b) => {
			const pathA = (a as any).webkitRelativePath || a.name;
			const pathB = (b as any).webkitRelativePath || b.name;
			return pathA.localeCompare(pathB);
		});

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

		// 임시로 파일들을 저장할 정보를 수집 (나중에 폴더명 변경 후 실제 저장)
		const filesToSave: { file: File; fileName: string; }[] = [];
		
		for (const [index, file] of sortedFiles.entries()) {
			const filePath = (file as any).webkitRelativePath || file.name;
			SummarDebug.log(1, `File ${index + 1}: ${filePath}`);
			if (isAudioFile(file)) {
				filesToSave.push({ file, fileName: file.name });
			}
		}

		this.startTimer()

		// Process files in parallel
		const handler = this;
		// 최대 동시 요청 개수
		const MAX_CONCURRENT = 2;

		// Promise pool로 동시 transcription 제한 (stock 현상 없는 안전한 패턴)
		async function runWithConcurrencyLimit(tasks: (() => Promise<any>)[], limit: number): Promise<any[]> {
			const results: any[] = [];
			let next = 0;
			let active = 0;
			return new Promise((resolve, reject) => {
				function runNext() {
					if (next >= tasks.length && active === 0) {
						resolve(results);
						return;
					}
					while (active < limit && next < tasks.length) {
						const current = next++;
						active++;
						tasks[current]().then((result) => {
							results[current] = result;
							active--;
							runNext();
						}).catch(reject);
					}
				}
				runNext();
			});
		}

		// transcriptionPromises를 함수 배열로 변경
		const transcriptionTasks = filesToSave.map((fileInfo) => async () => {
			const { file, fileName } = fileInfo;
			const audioFilePath = normalizePath(`${noteFilePath}/${fileName}`);
			SummarDebug.log(1, `audioFilePath: ${audioFilePath}`);
			const match = fileName.match(/_(\d+)s\.(webm|wav|mp3|ogg|m4a)$/); // find
			const seconds = match ? parseInt(match[1], 10) : 0; // convert to seconds

			// 재시도 로직 래퍼
			async function transcribeWithRetry() {
				let lastError = null;
				for (let attempt = 1; attempt <= 3; attempt++) {
					try {
						// if (this.plugin.settings.sttModel === "gemini-2.0-flash") {
						if (this.plugin.settingsv2.recording.sttModel.toLowerCase().includes("gemini")) {
							const { base64, mimeType } = await this.readFileAsBase64(audioFilePath);
							const blob = file.slice(0, file.size, file.type);
							const duration = await getAudioDurationFromBlob(blob, fileName);
							SummarDebug.log(1, `==========\nsendAudioData() - file: ${fileName}, duration: ${duration} seconds`);
							const transcript = await this.callGeminiTranscription(base64, mimeType, duration) || "";
							SummarDebug.log(3, transcript);
							SummarDebug.log(1, 'seconds: ', seconds);
							const strContent = this.adjustSrtTimestamps(transcript, seconds);
							return strContent;
						} else if (this.plugin.settingsv2.recording.sttModel && this.plugin.settingsv2.recording.sttModel.toLowerCase().includes("google")) {
							const ext = fileName.split(".").pop()?.toLowerCase();
							const encoding = this.getEncodingFromExtension(ext);
							const { base64: audioBase64 } = await this.readFileAsBase64(audioFilePath);
							const transcript = await this.callGoogleTranscription(audioBase64, encoding as string);
							return transcript || "";
						} else {
							const blob = file.slice(0, file.size, file.type);
							const { body: finalBody, contentType } = await this.buildMultipartFormData(blob, fileName, file.type);
							const duration = await getAudioDurationFromBlob(blob, fileName);

							SummarDebug.log(1, `==========\nsendAudioData() - file: ${fileName}, duration: ${duration} seconds`);

							const data = await this.callWhisperTranscription(finalBody, contentType, duration);
							// SummarDebug.log(1, `sendAudioData() - 1st response data: ${JSON.stringify(data)}`);							

							// 응답 확인
							if (!data.segments || data.segments.length === 0) {
								SummarDebug.log(1, `No transcription segments received for file: ${fileName}`);
								if (data.text && data.text.length > 0) {
									return data.text;
								} else {
									SummarDebug.log(1, `No transcription text received for file: ${fileName}`);
									return "";
								}
							}

							SummarDebug.log(3, data);
							// SRT 포맷 변환
							const srtContent = data.segments
								.map((segment: any, index: number) => {
									const start = formatTime(segment.start + seconds);
									const end = formatTime(segment.end + seconds);
									const text = segment.text.trim();

									// return `${index + 1}\n${start} --> ${end}\n${text}\n`;
									return `${start} --> ${end}\n${text}\n`;
								})
								.join("");

							return srtContent;
						}
					} catch (error: any) {
						lastError = error;
						// 503 에러만 재시도, 그 외는 바로 break
						if (error && (error.status === 503 || (error.message && error.message.includes("503")))) {
							SummarDebug.error(1, `503 error on attempt ${attempt} for file ${fileName}, retrying...`, error);
							if (attempt < 3) await new Promise(res => setTimeout(res, 1000 * attempt));
							continue;
						} else {
							SummarDebug.error(1, `Error processing file ${fileName}:`, error);
							break;
						}
					}
				}
				SummarDebug.error(1, `Failed to transcribe file ${fileName} after 3 attempts. Last error:`, lastError);
				this.stopTimer();
				return { __isTranscribeError: true, error: lastError };
			}
			// 실제 호출
			return await transcribeWithRetry.call(this);
		});

		// Wait for all transcriptions to complete
		const transcriptions = await runWithConcurrencyLimit(transcriptionTasks, MAX_CONCURRENT);

        // 실패 파일 정보 수집
        const failedFiles: { name: string, error: any }[] = [];
        filesToSave.forEach((fileInfo, idx) => {
            const t = transcriptions[idx];
            const isEmpty = (typeof t === 'string') ? t.trim() === "" : !t;
            if (!t || isEmpty) {
                if (typeof t === 'object' && t !== null && t.__isTranscribeError) {
                    failedFiles.push({ name: fileInfo.fileName, error: t.error });
                } else {
                    failedFiles.push({ name: fileInfo.fileName, error: null });
                }
            }
        });

        if (failedFiles.length > 0) {
			this.stopTimer();

            let errorMsg = '\u274C Failed to transcribe some audio files. All files must be processed successfully to proceed.\n';
            errorMsg += failedFiles.map(f => {
                let errStr = f.error ? (f.error.status ? `[${f.error.status}] ` : '') + (f.error.message || f.error.toString?.() || f.error) : 'Unknown error';
                return `- ${f.name}: ${errStr}`;
            }).join('\n');
            this.updateOutputText(errorMsg);
            throw new Error("One or more audio transcriptions failed. Aborting next steps.");
        }

        // Combine all transcriptions with filename headers
		transcriptedText = filesToSave
			.map((fileInfo, idx) => {
				const header = `----- [${fileInfo.fileName}] ------\n`;
				const t = transcriptions[idx];
				// string이 아니면 빈 문자열로 대체
				return header + (typeof t === "string" ? t : "");
			})
			.join("\n");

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
								givenFolderPath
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
							givenFolderPath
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
					SummarDebug.error(1, `Error saving file: ${audioFilePath}`, error);
				}
			} else {
				SummarDebug.log(1, `File already exists: ${audioFilePath}`);
			}

			audioList += `![[${audioFilePath}]]\n`;
			SummarDebug.log(1, `audioList: ${audioList}`);
		}

		// 폴더명 변경이 완료된 후 baseFilePath 계산
		const baseFilePath = normalizePath(`${noteFilePath}/${folderPath}`);

		const existingFile = this.plugin.app.vault.getAbstractFileByPath(`${baseFilePath} transcript.md`);
		let newFilePath = "";
		if (existingFile && existingFile instanceof TFile) {
			// If the file exists, find a new unique filename
			newFilePath = getAvailableFilePath(baseFilePath, " transcript.md", this.plugin);
			SummarDebug.log(1, `File already exists. Created new file: ${newFilePath}`);
		} else {
			// If the file does not exist, create it
			newFilePath = `${baseFilePath} transcript.md`;
			SummarDebug.log(1, `File created: ${newFilePath}`);
		}

		// 미팅 정보를 포함한 transcription 내용 생성
		let transcriptionContent = "";
		if (meetingInfoContent) {
			transcriptionContent = `${meetingInfoContent}\n\n---\n\n## 🎵 Audio Files\n${audioList}\n## 📝 Transcription\n${transcriptedText}`;
		} else {
			// 미팅 정보를 찾지 못한 경우 안내 메시지 추가
			const noMeetingInfo = `## 📋 Meeting Information\n\n⚠️ **No calendar event found for this recording time**\n\nThis transcription was created without associated calendar information. You can manually add meeting details if needed.\n\n---\n\n`;
			transcriptionContent = `${noMeetingInfo}## 🎵 Audio Files\n${audioList}\n## 📝 Transcription\n${transcriptedText}`;
		}

		await this.plugin.app.vault.create(newFilePath, transcriptionContent);

		this.pushOutputPrompt(this.sttPrompt);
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
		
		this.stopTimer();
		return {transcriptedText, newFilePath};

		function formatTime(seconds: number): string {
			const hours = Math.floor(seconds / 3600).toString().padStart(2, "0");
			const minutes = Math.floor((seconds % 3600) / 60).toString().padStart(2, "0");
			const secs = Math.floor(seconds % 60).toString().padStart(2, "0");
			const milliseconds = Math.floor((seconds % 1) * 1000).toString().padStart(3, "0");
	
			return `${hours}:${minutes}:${secs}.${milliseconds}`;
		}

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

		function getEncodingFromExtension(ext?: string): string | null {
			switch (ext) {
			  case "webm": return "WEBM_OPUS";
			  case "mp3": return "MP3";
			  case "wav": return "LINEAR16";
			  case "ogg": return "OGG_OPUS";
			  case "m4a": return "MP4";
			  default: return null;
			}
		}

	}


	private sttProvider(model: string): GenAiProvider {
		if (/google/i.test(model)) return "google-speech";
		return /gemini/i.test(model) ? "gemini" : "openai";
	}

	private sttConnection(model: string) {
		return resolveGenAiConnection(this.plugin.settingsv2.common, this.sttProvider(model), "transcription", model);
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
		return map[normalized] ?? "ko"; 
	}

	async buildMultipartFormData(blob: Blob, fileName: string, fileType: string): Promise<{ body: Blob, contentType: string }> {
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


		// addField("model", this.plugin.settings.sttModel || "whisper-1");
		addField("model", this.plugin.settingsv2.recording.sttModel || this.plugin.getDefaultModel("sttModel"));

		if (this.plugin.settingsv2.recording.recordingLanguage) {
			addField("language", this.mapLanguageToWhisperCode(this.plugin.settingsv2.recording.recordingLanguage));
		}

		addField("response_format", this.plugin.settingsv2.recording.sttModel === "whisper-1" ? "verbose_json" : "json");

		let init_prompt = ``;

		if (this.plugin.settingsv2.recording.sttModel === "whisper-1") {
			if (this.plugin.settingsv2.recording.customVocabulary && 
				this.plugin.settingsv2.recording.customVocabulary.length > 0 ) {
				init_prompt += `${this.plugin.settingsv2.recording.customVocabulary}`;
			}
		} else {
			if (this.plugin.settingsv2.recording.sttPrompt[this.plugin.settingsv2.recording.sttModel]) {
				init_prompt += this.plugin.settingsv2.recording.sttPrompt[this.plugin.settingsv2.recording.sttModel];
			}
			if (this.plugin.settingsv2.recording.customVocabulary && 
				this.plugin.settingsv2.recording.customVocabulary.length > 0 ) {
				init_prompt += `\n\nWhen transcribing, ` + 
							`make sure to recognize and spell the following terms correctly: ` +
							`${this.plugin.settingsv2.recording.customVocabulary}`;
			}
			this.sttPrompt = this.plugin.settingsv2.recording.sttPrompt[this.plugin.settingsv2.recording.sttModel];
		}
		if (init_prompt.length > 0 ) {
			SummarDebug.log(3, `buildMultipartFormData() - [${init_prompt}]`);
			addField("prompt", init_prompt);
		}
	
		const arrayBuffer = await blob.arrayBuffer();
		addFileField("file", fileName, fileType, arrayBuffer);

		bodyParts.push(encoder.encode(`--${boundary}--${CRLF}`));

		return {
			body: new Blob(bodyParts, { type: `multipart/form-data; boundary=${boundary}` }),
			contentType: `multipart/form-data; boundary=${boundary}`
		};
	}

	async callWhisperTranscription(requestbody: Blob, contentType: string, duration: number): Promise<any> {
		const sttModel = this.plugin.settingsv2.recording.sttModel;
		const summarai = new SummarAI(this.plugin, sttModel, 'stt');
		if (!summarai.hasKey(true, this.outputRecord.key, this.outputRecord.label as string)) return '';			

		
		const json = await summarai.audioTranscription((await requestbody.arrayBuffer() as ArrayBuffer), contentType, duration);
		return json;
    }

	////////////////////////////
	async readFileAsBase64(filePath: string): Promise<{ base64:string; mimeType: string }> {
		const arrayBuffer = await this.plugin.app.vault.adapter.readBinary(filePath);
		const uint8Array = new Uint8Array(arrayBuffer);
		const mimeType = detectMimeType(uint8Array);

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
			return 'application/octet-stream';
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
	
	async callGeminiTranscription(base64: string, mimeType: string, duration: number): Promise<string | null> {
		const sttModel = this.plugin.settingsv2.recording.sttModel;
		const summarai = new SummarAI(this.plugin, sttModel, 'stt');
		if (!summarai.hasKey(true, this.outputRecord.key, this.outputRecord.label as string)) return '';			

		// sttModel에 따라 적절한 prompt 선택
		let systemInstruction = "";
		if (this.plugin.settingsv2.recording.sttPrompt[sttModel]) {
			systemInstruction = this.plugin.settingsv2.recording.sttPrompt[sttModel];
		} else {
			// fallback to default instruction
			systemInstruction = `You are an expert in audio-to-text transcription.\n\n1. Accurately transcribe the provided audio content into text.\n2. You MUST output the transcription in SRT (SubRip Text) format only.\n3. Split each subtitle entry into segments of 2-3 seconds.\n4. Follow this strict SRT format for every output:\n   - ommit Sequential number\n   - Start time --> End time (in 00:00:00.000 --> 00:00:00.000 format)\n   - Text content\n   - Blank line (to separate from next entry)\n\n5. Include appropriate punctuation and paragraphing according to the language's grammar and context.\n6. Indicate non-verbal sounds, music, or sound effects in brackets, such as [noise], [music], [applause], etc.\n7. If multiple speakers are present, clearly indicate speaker changes (e.g., "Speaker 1: Hello").\n\nYour response must contain ONLY the SRT format transcript with no additional explanation or text.`;
		}
		
		if (this.plugin.settingsv2.recording.recordingLanguage) {
			systemInstruction += ` The input language is ${this.mapLanguageToWhisperCode(this.plugin.settingsv2.recording.recordingLanguage)}.`;
		}

		// this.pushOutputPrompt(systemInstruction);
		this.sttPrompt = systemInstruction;
		
		if (this.plugin.settingsv2.recording.customVocabulary && 
			this.plugin.settingsv2.recording.customVocabulary.length > 0 ) {
			systemInstruction += `\nWhen transcribing, ` + 
								 `make sure to recognize and spell the following terms correctly: ` +
								 `${this.plugin.settingsv2.recording.customVocabulary}.\n`;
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

			await summarai.completeWithBody(bodyContent, duration);
			const status = summarai.response.status;
			const result = summarai.response.text;


			if (status !== 200) {
				throw new Error(`API 오류 (${status}): ${result}`);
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
			throw new Error(`Error calling gemini api: ${error.message}`);
		}
	}



	adjustSrtTimestamps(srtContent: string, secondsToAdd: number): string {
		// timestamp format: 00:00:00,000 --> 00:00:00,000
		const timestampRegex = /(\d{2}):(\d{2}):(\d{2}).(\d{3}) --> (\d{2}):(\d{2}):(\d{2}).(\d{3})/g;
		
	    let adjustedContent = srtContent.replace(
			/(\d{2}):(\d{2}):(\d{2})\.(\d{3}) --> (\d{2}):(\d{2}):(\d{2})\.(\d{3})/g, 
			(match, startHour, startMin, startSec, startMs, endHour, endMin, endSec, endMs) => {
				// 시작 시간에 초 추가
				const startTime = new Date(0);
				startTime.setHours(parseInt(startHour, 10));
				startTime.setMinutes(parseInt(startMin, 10));
				startTime.setSeconds(parseInt(startSec, 10) + secondsToAdd); // 초 추가
				startTime.setMilliseconds(parseInt(startMs, 10));
				
				// 종료 시간에 초 추가
				const endTime = new Date(0);
				endTime.setHours(parseInt(endHour, 10));
				endTime.setMinutes(parseInt(endMin, 10));
				endTime.setSeconds(parseInt(endSec, 10) + secondsToAdd); // 초 추가
				endTime.setMilliseconds(parseInt(endMs, 10));
				
				// 새 타임스탬프 형식으로 변환 (원래 형식과 동일하게 HH:MM:SS.mmm)
				const newStartTime = `${padZero(startTime.getHours())}:${padZero(startTime.getMinutes())}:${padZero(startTime.getSeconds())}.${padZeroMs(startTime.getMilliseconds())}`;
				const newEndTime = `${padZero(endTime.getHours())}:${padZero(endTime.getMinutes())}:${padZero(endTime.getSeconds())}.${padZeroMs(endTime.getMilliseconds())}`;
				
				return `${newStartTime} --> ${newEndTime}`;
			}
		);
		adjustedContent = adjustedContent.replace(
			/(\d{2}):(\d{2})\.(\d{3}) --> (\d{2}):(\d{2})\.(\d{3})/g,
			(match, startMin, startSec, startMs, endMin, endSec, endMs) => {
				// 시작 시간에 초 추가
				const startTime = new Date(0);
				startTime.setHours(0); // 시간은 0으로 설정
				startTime.setMinutes(parseInt(startMin, 10));
				startTime.setSeconds(parseInt(startSec, 10) + secondsToAdd); // 초 추가
				startTime.setMilliseconds(parseInt(startMs, 10));
				
				// 종료 시간에 초 추가
				const endTime = new Date(0);
				endTime.setHours(0); // 시간은 0으로 설정
				endTime.setMinutes(parseInt(endMin, 10));
				endTime.setSeconds(parseInt(endSec, 10) + secondsToAdd); // 초 추가
				endTime.setMilliseconds(parseInt(endMs, 10));
				
				// 시간 값에 따라 출력 형식 결정
				// 60분 이상으로 변경된 경우 HH:MM:SS.mmm 형식으로 변환
				const newStartTime = `${padZero(startTime.getHours())}:${padZero(startTime.getMinutes())}:${padZero(startTime.getSeconds())}.${padZeroMs(startTime.getMilliseconds())}`;
				const newEndTime = `${padZero(endTime.getHours())}:${padZero(endTime.getMinutes())}:${padZero(endTime.getSeconds())}.${padZeroMs(endTime.getMilliseconds())}`;

				return `${newStartTime} --> ${newEndTime}`;
			}
		);
		return adjustedContent;
		
		/**
		 * Fill hours, minutes, and seconds with a two-digit string (e.g. 5 -> "05")
		 */
		function padZero(num: number): string {
			return num.toString().padStart(2, '0');
		}
		
		/**
		 * Fill milliseconds with a three-digit string (e.g. 5 -> "005")
		 */
		function padZeroMs(num: number): string {
			return num.toString().padStart(3, '0');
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
		givenFolderPath: string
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

		// 폴더 이름 변경 및 파일 이동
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
					await this.plugin.app.vault.adapter.rmdir(oldPath, false);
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
function isAudioFile(file: File): boolean {
	const audioExtensions = ['.mp3', '.wav', '.webm', '.ogg', '.m4a'];
	const fileName = file.name.toLowerCase();
	return audioExtensions.some(ext => fileName.endsWith(ext)) || file.type.startsWith('audio/');
}

async function getAudioDurationFromBlob(blob: Blob, fileName: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    audio.preload = "metadata";

    audio.onloadedmetadata = () => {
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
    audio.onerror = (e) => reject("Failed to load audio metadata");
    audio.src = URL.createObjectURL(blob);
  });
}