import { jest } from '@jest/globals';
import { TextDecoder, TextEncoder } from 'util';
import { webcrypto } from 'crypto';
Object.defineProperty(global, 'crypto', { configurable: true, value: webcrypto });
import * as segments from '../../src/stt-segments';
import * as globals from '../../src/globals';
import { TranscriptionJob } from '../../src/transcription-job';
import { AudioHandler } from '../../src/audiohandler';
import { mockApp, mockPlugin } from '../setup';

function toArrayBuffer(text: string): ArrayBuffer {
  const encoded = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(encoded.length);
  new Uint8Array(buffer).set(encoded);
  return buffer;
}

class TestBlob {
  private parts: BlobPart[];
  type: string;

  constructor(parts: BlobPart[], options?: { type?: string }) {
    this.parts = parts;
    this.type = options?.type ?? '';
  }

  async text(): Promise<string> {
    const decoder = new TextDecoder();
    return this.parts.map((part) => {
      if (typeof part === 'string') {
        return part;
      }
      if (part instanceof ArrayBuffer) {
        return decoder.decode(part);
      }
      if (ArrayBuffer.isView(part)) {
        return decoder.decode(part as Uint8Array);
      }
      return String(part);
    }).join('');
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const text = await this.text();
    return toArrayBuffer(text);
  }
}

if (!(global as any).TextEncoder) {
  (global as any).TextEncoder = TextEncoder;
}

if (!(global as any).TextDecoder) {
  (global as any).TextDecoder = TextDecoder;
}

(global as any).Blob = TestBlob as unknown as typeof Blob;

describe('AudioHandler', () => {
  let audioHandler: any;
  let mockFiles: File[];

  beforeEach(() => {
    jest.clearAllMocks();

    // Mock audio files
    mockFiles = [
      new File(['audio content'], 'test1.mp3', { type: 'audio/mp3' }),
      new File(['audio content'], 'test2.wav', { type: 'audio/wav' }),
      new File(['not audio'], 'document.txt', { type: 'text/plain' })
    ];

    // Create mock AudioHandler
    audioHandler = {
      plugin: mockPlugin,
      initOutputRecord: jest.fn(),
      updateOutputText: jest.fn(),
      sendAudioData: jest.fn(),
      filterAudioFiles: jest.fn(),
      transcribeAudio: jest.fn()
    };
  });

  describe('audio file filtering', () => {
    test('should filter only audio files from FileList', () => {
      const filterAudioFiles = (files: File[]) => {
        return files.filter(file =>
          file.type.startsWith("audio/") ||
          file.name.toLowerCase().endsWith(".mp3") ||
          file.name.toLowerCase().endsWith(".wav") ||
          file.name.toLowerCase().endsWith(".ogg") ||
          file.name.toLowerCase().endsWith(".m4a") ||
          file.name.toLowerCase().endsWith(".webm")
        );
      };

      const audioFiles = filterAudioFiles(mockFiles);

      expect(audioFiles).toHaveLength(2);
      expect(audioFiles[0].name).toBe('test1.mp3');
      expect(audioFiles[1].name).toBe('test2.wav');
    });

    test('should handle various audio file extensions', () => {
      const audioFiles = [
        new File([''], 'test.mp3', { type: 'audio/mp3' }),
        new File([''], 'test.wav', { type: 'audio/wav' }),
        new File([''], 'test.ogg', { type: 'audio/ogg' }),
        new File([''], 'test.m4a', { type: 'audio/mp4' }),
        new File([''], 'test.webm', { type: 'audio/webm' })
      ];

      const filterAudioFiles = (files: File[]) => {
        return files.filter(file =>
          file.type.startsWith("audio/") ||
          file.name.toLowerCase().endsWith(".mp3") ||
          file.name.toLowerCase().endsWith(".wav") ||
          file.name.toLowerCase().endsWith(".ogg") ||
          file.name.toLowerCase().endsWith(".m4a") ||
          file.name.toLowerCase().endsWith(".webm")
        );
      };

      const filtered = filterAudioFiles(audioFiles);
      expect(filtered).toHaveLength(5);
    });
  });

  describe('sendAudioData', () => {
    test('should handle file sorting by relative path', () => {
      const files = [
        { name: 'file3.mp3', webkitRelativePath: 'folder/file3.mp3' },
        { name: 'file1.mp3', webkitRelativePath: 'folder/file1.mp3' },
        { name: 'file2.mp3', webkitRelativePath: 'folder/file2.mp3' }
      ] as any[];

      const sortFiles = (files: any[]) => {
        return files.sort((a, b) => {
          const pathA = a.webkitRelativePath || a.name;
          const pathB = b.webkitRelativePath || b.name;
          return pathA.localeCompare(pathB);
        });
      };

      const sorted = sortFiles([...files]);

      expect(sorted[0].name).toBe('file1.mp3');
      expect(sorted[1].name).toBe('file2.mp3');
      expect(sorted[2].name).toBe('file3.mp3');
    });
  });

  describe('UI updates', () => {
    test('should initialize output record for transcription', () => {
      audioHandler.initOutputRecord('transcript');
      expect(audioHandler.initOutputRecord).toHaveBeenCalledWith('transcript');
    });

    test('should update output text with progress messages', () => {
      const fileNames = ['test1.mp3', 'test2.wav'].join('\n');
      const message = `Audio files to be sent:\n${fileNames}\n\nConverting audio to text using [whisper-1] ...`;
      
      audioHandler.updateOutputText(message);
      expect(audioHandler.updateOutputText).toHaveBeenCalledWith(message);
    });
  });

  describe('transcription methods', () => {
    test('should handle transcription with different STT models', async () => {
      const mockTranscription = 'This is the transcribed text from audio';
      
      audioHandler.transcribeAudio = jest.fn().mockImplementation(async (audioFile: File, model: string) => {
        return `Transcribed with ${model}: ${mockTranscription}`;
      });

      const result = await audioHandler.transcribeAudio(mockFiles[0], 'whisper-1');
      expect(result).toContain('whisper-1');
      expect(result).toContain(mockTranscription);
    });

    test('should handle transcription errors gracefully', async () => {
      audioHandler.transcribeAudio = jest.fn().mockImplementation(async (audioFile: File, model: string) => {
        throw new Error('Transcription failed');
      });

      try {
        await audioHandler.transcribeAudio(mockFiles[0], 'whisper-1');
      } catch (error) {
        expect((error as Error).message).toBe('Transcription failed');
      }
    });
  });

  describe('file management', () => {
    test('should handle folder path validation with sanitizeFileName', () => {
      // Mock the sanitizeFileName function
      const mockSanitizeFileName = jest.fn();
      mockSanitizeFileName.mockImplementation((fileName: string) => {
        return fileName
          .replace(/[<>:"/\\|?*#\[\]^(){}`;~`]/g, '-')
          .replace(/\s+/g, ' ')
          .replace(/-{2,}/g, '-')
          .replace(/^[-\s]+|[-\s]+$/g, '')
          .trim();
      });

      expect(mockSanitizeFileName('')).toBe('');
      expect(mockSanitizeFileName('valid-folder')).toBe('valid-folder');
      expect(mockSanitizeFileName('invalid<>folder')).toBe('invalid-folder');
    });    test('should generate appropriate file names for transcriptions', () => {
      const generateTranscriptionFileName = (originalName: string) => {
        const baseName = originalName.replace(/\.[^/.]+$/, '');
        const sanitized = baseName.replace(/[<>:"/\\|?*]/g, '-');
        return `${sanitized}-transcription.md`;
      };

      expect(generateTranscriptionFileName('audio.mp3')).toBe('audio-transcription.md');
      expect(generateTranscriptionFileName('my recording.wav')).toBe('my recording-transcription.md');
      expect(generateTranscriptionFileName('file<>name.m4a')).toBe('file--name-transcription.md');
    });
  });
});

describe('AudioHandler custom vocabulary integration', () => {
  const createPluginStub = (recordingOverrides: Partial<{
    sttModel: string;
    customVocabulary: string;
    sttPrompt: Record<string, string>;
    recordingLanguage?: string;
  }> = {}) => {
    const recordingDefaults = {
      sttModel: 'whisper-1',
      customVocabulary: '',
      sttPrompt: {} as Record<string, string>,
      recordingLanguage: 'en',
    };

    return {
      app: {
        vault: {
          adapter: {
            readBinary: jest.fn(async () => new ArrayBuffer(0)),
          },
        },
      },
      manifest: { version: '1.0.0' },
      settingsv2: {
        common: {
          openaiApiKey: 'sk-test',
          googleApiKey: 'gk-test',
        },
        recording: { ...recordingDefaults, ...recordingOverrides },
        system: { debugLevel: 0 },
      },
      generateUniqueId: jest.fn().mockReturnValue('output-key'),
      clearAllOutputItems: jest.fn(async () => undefined),
      pushOutputPrompt: jest.fn(),
      updateOutputText: jest.fn(),
      appendOutputText: jest.fn(),
      getOutputText: jest.fn(),
      setNewNoteName: jest.fn(),
      foldOutput: jest.fn(),
      getDefaultModel: jest.fn().mockReturnValue('whisper-1'),
    } as any;
  };

const createHandler = (overrides?: Partial<{
    sttModel: string;
    customVocabulary: string;
    sttPrompt: Record<string, string>;
    recordingLanguage?: string;
  }>) => {
    const plugin = createPluginStub(overrides);
    const handler = new AudioHandler(plugin);
    return { handler, plugin };
  };

  const createAudioBlob = () => ({
    arrayBuffer: async () => toArrayBuffer('audio data'),
  }) as unknown as Blob;

  test.each([false, true])('names the missing Gemini credential before sending audio (PAT=%s)', async useGenAiPat => {
    const { handler, plugin } = createHandler({ sttModel: 'gemini-3.8-flash' });
    Object.assign(plugin.settingsv2.common, { useGenAiPat, genAiGatewayUrl: 'https://gateway.example',
      googleApiKey: useGenAiPat ? 'provider' : '', genAiPat: useGenAiPat ? '' : 'ck-hidden' });
    const send = jest.spyOn(handler, 'callGeminiTranscription');
    await expect(handler.sendAudioData([new File(['audio'], 'sample.wav')])).rejects.toThrow(useGenAiPat ? 'PAT' : 'Gemini API Key');
    expect(send).not.toHaveBeenCalled();
  });

  test('missing provider credentials stop the real transcription before a summary can start', async () => {
    const { handler, plugin } = createHandler({ sttModel: 'whisper-1' });
    plugin.settingsv2.common.openaiApiKey = '';
    jest.spyOn(handler, 'initOutputRecord').mockImplementation(() => {});
    jest.spyOn(handler, 'updateOutputText').mockReturnValue('');
    await expect(handler.sendAudioData([new File(['audio'], 'sample.wav')])).rejects.toThrow();
  });

  test('stops before sending audio if the selected gateway changes during decoding', async () => {
    const { handler, plugin } = createHandler({ sttModel: 'gpt-transcribe' });
    const common = plugin.settingsv2.common;
    Object.assign(common, { useGenAiPat: true, genAiGatewayUrl: 'https://gateway.example', genAiPat: 'ck-fake', openaiApiKey: '' });
    const samples = new Float32Array(4000);
    samples.fill(0.1, 1000, 2000);
    const decode = jest.spyOn(segments, 'decodeSpeech').mockImplementation(async () => {
      common.genAiGatewayUrl = 'https://gateway.example/team';
      return { samples, rate: 1000 };
    });
    const provider = jest.spyOn(handler, 'callWhisperTranscription');
    const files = new Map<string, string>();
    const adapter = {
      exists: async (path: string) => files.has(path),
      mkdir: async () => {}, list: async () => ({ files: [], folders: [] }),
      read: async (path: string) => files.get(path)!,
      write: async (path: string, value: string) => { files.set(path, value); },
      rename: async (from: string, to: string) => { files.set(to, files.get(from)!); files.delete(from); }
    };
    const create = jest.fn();
    plugin.PLUGIN_DIR = '.obsidian/plugins/summar';
    plugin.app = { vault: { adapter, create }, workspace: {} };
    const file = Object.assign(new File([], 'test.wav'), { arrayBuffer: async () => new TextEncoder().encode('test audio').buffer });
    try {
      await expect(handler.sendAudioData([file], 'Meeting')).rejects.toThrow('Transcription connection changed');
      expect(provider).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(JSON.stringify([...files])).not.toContain('ck-fake');
    } finally {
      provider.mockRestore();
      decode.mockRestore();
    }
  });

  test.each([false, true])('checks Gemini settings before reading audio and retries provider failure (PAT=%s)', async useGenAiPat => {
    const { handler, plugin } = createHandler({ sttModel: 'gemini-3.5-flash-lite' });
    plugin.settingsv2.common.openaiApiKey = '';
    Object.assign(plugin.settingsv2.common, { useGenAiPat, genAiPat: 'ck-test', genAiGatewayUrl: 'https://gateway.example' });
    plugin.settingsv2.saveSettings = jest.fn(async () => {});
    const load = jest.spyOn(globals, 'SummarRequestUrlWithTimeout').mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ status: 200, json: { common: { geminiProject: 'example-project' } } });
    const file = Object.assign(new File(['audio'], 'sample.wav', { type: 'audio/wav' }), {
      arrayBuffer: jest.fn(async () => new TextEncoder().encode('audio').buffer)
    });
    const stored = new Map<string,string>();
    const adapter = {
      exists: async (p: string) => stored.has(p),
      mkdir: jest.fn(), list: async () => ({ files: [], folders: [] }),
      read: async (p: string) => stored.get(p),
      write: async (p: string, text: string) => { stored.set(p,text); },
      rename: async (a: string, b: string) => { stored.set(b,stored.get(a)!); stored.delete(a); },
      rmdir: jest.fn(), readBinary: jest.fn()
    };
    const create = jest.fn();
    plugin.app = { vault: { adapter, create, getAbstractFileByPath: () => null }, workspace: {} };
    plugin.PLUGIN_DIR = '.obsidian/plugins/summar';
    plugin.settingsv2.recording.saveTranscriptAndRefineToNewNote = true;
    plugin.dailyNotesHandler = { addMeetingLinkToDailyNote: jest.fn() };
    const audio = jest.spyOn(global, 'Audio').mockImplementation(() => {
      const element = { duration: 2, onloadedmetadata: () => {} };
      queueMicrotask(() => element.onloadedmetadata());
      return element as unknown as HTMLAudioElement;
    });
    Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} });
    const raw = '[ 02:36:34 --> 02:37:14 |  ] hello\n[ 01:50:475 --> 01:49:835 ] still speaking\nwithout a timestamp';
    const provider = jest.spyOn(handler, 'callGeminiTranscription')
      .mockRejectedValueOnce(Object.assign(new Error('Bad credentials'), { status: 401 }))
      .mockResolvedValue(raw);
    try {
      if (useGenAiPat) {
        await expect(handler.sendAudioData([file], 'Meeting')).rejects.toThrow(/company network/);
        expect(file.arrayBuffer).not.toHaveBeenCalled();
      }
      await expect(handler.sendAudioData([file], 'Meeting')).rejects.toThrow(/Bad credentials/);
      expect(create).not.toHaveBeenCalled();
      stored.set('Meeting/sample.wav','audio');
      adapter.rmdir.mockImplementationOnce(async () => { throw new Error("Temporary folder is locked"); });
      const result = await handler.sendAudioData([file], 'Meeting');
      expect(provider).toHaveBeenCalledTimes(2);
      expect(provider.mock.calls[0].slice(0,3)).toEqual([btoa('audio'), 'audio/wav', 2]);
      expect(result.transcriptedText).toContain(raw);
      expect(String(create.mock.calls[0][1])).toContain(raw);
      expect(create).toHaveBeenCalledTimes(1);
      expect(adapter.readBinary).not.toHaveBeenCalled();
      expect(load).toHaveBeenCalledTimes(useGenAiPat ? 2 : 0);
    } finally {
      load.mockRestore();
      audio.mockRestore();
    }
  });

  test.each([true, false])('resumes cached GPT cues and saves a transcript after the hard failure clears (blank recovered=%s)', async (recovers) => {
    const { handler, plugin } = createHandler({ sttModel: 'gpt-transcribe' });
    const samples = new Float32Array(12000);
    for (const offset of [1000, 5000, 9000]) samples.fill(0.1, offset, offset + 500);
    const decoded = jest.spyOn(segments, 'decodeSpeech').mockResolvedValue({ samples, rate: 1000 });
    const cached = new Map<string, string>();
    const storage = {
      exists: async (path: string) => cached.has(path),
      list: async () => ({ files: [], folders: [] }),
      mkdir: async () => {}, rmdir: async () => {},
      read: async (path: string) => cached.get(path)!,
      write: async (path: string, value: string) => { cached.set(path, value); },
      rename: async (a: string, b: string) => { cached.set(b, cached.get(a)!); cached.delete(a); }
    };
    const file = Object.assign(new File([], 'test.wav'), { arrayBuffer: async () => new TextEncoder().encode('test audio').buffer });
    const options = handler['sttOptions']();
    plugin.PLUGIN_DIR = '.obsidian/plugins/summar';
    const create = jest.fn();
    plugin.app = { vault: { adapter: storage, create, getAbstractFileByPath: () => null }, workspace: {} };
    plugin.settingsv2.recording.saveTranscriptAndRefineToNewNote = true;
    plugin.dailyNotesHandler = { addMeetingLinkToDailyNote: jest.fn() };
    cached.set('Meeting/test.wav', 'audio');
    const open = () => TranscriptionJob.open(storage, plugin.PLUGIN_DIR + '/stt-jobs', 'vault:Meeting',
      [file], [segments.segmentationVersion, options]);
    let job = await open();
    const provider = jest.spyOn(handler, 'callWhisperTranscription')
      .mockResolvedValueOnce({ text: 'first' })
      .mockResolvedValueOnce({ text: ' ' })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ text: '' });
    try {
      const run = () => handler['transcribeFile'](file, 0, options, job);
      await expect(run()).rejects.toThrow(/^00:00:08.*text/);
      expect(provider).toHaveBeenCalledTimes(4);
      job.close();
      provider.mockResolvedValueOnce({ text: '' }).mockResolvedValueOnce({ text: 'last' })
        .mockResolvedValueOnce({ text: recovers ? 'middle' : '' });
      const result = await handler.sendAudioData([file], 'Meeting');
      expect(create).toHaveBeenCalledTimes(1);
      const note = String(create.mock.calls[0][1]);
      if (recovers) {
        expect(result.transcriptedText).toMatch(/first[\s\S]+middle[\s\S]+last/);
        expect(note).not.toContain('summar:missing');
      } else {
        expect(note).toMatch(/2 of 3 segments transcribed · 1 missing/);
        expect(note).toMatch(/first[\s\S]+00:00:04.850 --> 00:00:05.650\n\[Transcription missing[\s\S]+last/);
        expect(result.transcriptedText).toBe(note);
      }
      expect(provider).toHaveBeenCalledTimes(7);
    } finally {
      job.close();
      decoded.mockRestore();
    }
  });

  test.each(['whisper-1', 'gpt-transcribe'])('applies identical time limits to %s segments', async model => {
    const { handler } = createHandler({ sttModel: model });
    const file = Object.assign(new File(['audio'], 'sample.wav'), { arrayBuffer: async () => toArrayBuffer('audio') });
    const ranges = [{ start: 800, end: 1400 }, { start: 1000, end: 1800 }, { start: 920, end: 890 }];
    const decode = jest.spyOn(segments, 'decodeSpeech').mockResolvedValue({ samples: new Float32Array(1000), rate: 1000 });
    const wave = jest.spyOn(segments, 'waveChunk');
    const audio = jest.spyOn(global, 'Audio').mockImplementation(() => {
      const element = { duration: 1, onloadedmetadata: () => {} };
      queueMicrotask(() => element.onloadedmetadata());
      return element as unknown as HTMLAudioElement;
    });
    Object.assign(URL, { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} });
    const provider = jest.spyOn(handler, 'callWhisperTranscription').mockResolvedValue({
      text: 'accepted', segments: ranges.map((r, i) => ({ start: r.start / 1000, end: r.end / 1000,
        text: i ? 'unverified' : 'accepted' }))
    });
    const job = { remember: async () => ranges, transcribe: async (_key: string, requests: {run: () => Promise<string>}[]) =>
      (await Promise.all(requests.map(r => r.run()))).join('\n') };
    try {
      const result = await handler['transcribeFile'](file, 0, handler['sttOptions'](), job as any);
      expect(result).toContain('00:00:00.800 --> 00:00:01.000\naccepted');
      expect(result).toContain('summar:outside');
      expect(result).toContain('summar:invalid');
      expect(provider).toHaveBeenCalledTimes(1);
      if (model === 'gpt-transcribe') {
        expect(wave.mock.calls[0][1]).toEqual({ start: 800, end: 1000 });
        expect(provider.mock.calls[0][2]).toBe(0.2);
      }
    } finally {
      audio.mockRestore();
      wave.mockRestore();
      decode.mockRestore();
    }
  });

  test('sends each gpt-transcribe keyword once and passes the recording language', async () => {
    const { handler } = createHandler({ sttModel: 'gpt-transcribe', recordingLanguage: 'en-US',
      customVocabulary: 'Acme, Summar, Acme', sttPrompt: { 'gpt-transcribe': 'Keep acronyms' } });
    const { body } = await handler.buildMultipartFormData(createAudioBlob(), 'part.wav', 'audio/wav');
    const multipart = await body.text();
    expect(multipart).toContain('name="languages[]"\r\n\r\nen');
    expect(multipart.match(/name="keywords\[\]"/g)).toHaveLength(2);
    expect(multipart).toContain('Keep acronyms');
    expect(multipart).not.toContain('verbose_json');
  });

  test('includes custom vocabulary as prompt for whisper-1 model', async () => {
    const customVocabulary = 'Alpha, Beta, Gamma';
    const { handler } = createHandler({
      sttModel: 'whisper-1',
      customVocabulary,
    });

    const blob = createAudioBlob();
    const { body } = await handler.buildMultipartFormData(blob, 'sample.wav', 'audio/wav');
    const multipartBuffer = await (body as any).arrayBuffer();
    const multipart = new TextDecoder().decode(multipartBuffer);

    expect(multipart).toContain('name="prompt"');
    expect(multipart).toContain(customVocabulary);
    expect(multipart).not.toContain('When transcribing, make sure to recognize');
  });

  test('appends guidance with custom vocabulary for non-whisper models', async () => {
    const customVocabulary = 'API Gateway, Lambda, DynamoDB';
    const model = 'gemini-1.5-flash';
    const basePrompt = 'Base transcription instructions';
    const { handler } = createHandler({
      sttModel: model,
      customVocabulary,
      sttPrompt: { [model]: basePrompt },
    });

    const blob = createAudioBlob();
    const { body } = await handler.buildMultipartFormData(blob, 'meeting.webm', 'audio/webm');
    const multipartBuffer = await (body as any).arrayBuffer();
    const multipart = new TextDecoder().decode(multipartBuffer);

    expect(multipart).toContain(`name="model"\r\n\r\n${model}`);
    expect(multipart).toContain(basePrompt);
    expect(multipart).toContain('When transcribing, make sure to recognize and spell the following terms correctly:');
    expect(multipart).toContain(customVocabulary);
  });

  test('omits prompt field when no custom vocabulary or prompt is provided', async () => {
    const { handler } = createHandler({
      sttModel: 'whisper-1',
      customVocabulary: '',
      sttPrompt: {},
    });

    const blob = createAudioBlob();
    const { body } = await handler.buildMultipartFormData(blob, 'clip.ogg', 'audio/ogg');
    const multipartBuffer = await (body as any).arrayBuffer();
    const multipart = new TextDecoder().decode(multipartBuffer);

    expect(multipart).not.toContain('name="prompt"');
  });
});
