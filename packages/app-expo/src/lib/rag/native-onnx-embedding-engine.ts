import * as FileSystem from "expo-file-system/legacy";
import { InferenceSession, Tensor } from "onnxruntime-react-native";
import type { ILocalEmbeddingEngine } from "@readany/core/ai/local-embedding-service";

const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;

type PoolingStrategy = "cls" | "mean";
type MobileModel = { hfModelId: string; pooling: PoolingStrategy; maxTokens: number };

const MOBILE_MODELS: Record<string, MobileModel> = {
  "bge-small-zh-v1.5": {
    hfModelId: "Xenova/bge-small-zh-v1.5",
    pooling: "cls",
    maxTokens: 128,
  },
  "all-MiniLM-L6-v2": {
    hfModelId: "Xenova/all-MiniLM-L6-v2",
    pooling: "mean",
    maxTokens: 128,
  },
  "bge-small-en-v1.5": {
    hfModelId: "Xenova/bge-small-en-v1.5",
    pooling: "cls",
    maxTokens: 128,
  },
  "multilingual-e5-small": {
    hfModelId: "Xenova/multilingual-e5-small",
    pooling: "mean",
    maxTokens: 128,
  },
  "bge-m3": {
    hfModelId: "Xenova/bge-m3",
    pooling: "cls",
    maxTokens: 256,
  },
};

type TokenizerModel = {
  type?: string;
  vocab?: Record<string, number> | Array<[string, number]>;
  unk_id?: number;
  unk_token?: string;
};

type TokenizerFile = {
  model?: TokenizerModel;
  added_tokens?: Array<{ id?: number; content?: string }>;
};

type LoadedTokenizer =
  | { type: "wordpiece"; vocab: Record<string, number> }
  | {
      type: "unigram";
      vocab: Map<string, { id: number; score: number }>;
      unkId: number;
      bosId: number;
      eosId: number;
    };

/** Native Android/iOS implementation for the compact Chinese BGE model. */
export class NativeOnnxEmbeddingEngine implements ILocalEmbeddingEngine {
  private session: InferenceSession | null = null;
  private tokenizer: LoadedTokenizer | null = null;
  private loadedModelId: string | null = null;

  init(): void {}

  async load(modelId: string, _hfModelId: string, onProgress?: (p: number) => void): Promise<void> {
    const model = MOBILE_MODELS[modelId];
    if (!model) throw new Error(`Unsupported mobile local embedding model: ${modelId}`);
    if (this.session && this.tokenizer && this.loadedModelId === modelId) return;
    await this.dispose();
    const directory = `${FileSystem.documentDirectory}readany-models/${modelId}`;
    await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    const modelPath = `${directory}/model_quantized.onnx`;
    const tokenizerPath = `${directory}/tokenizer.json`;
    const readyPath = `${directory}/.ready`;
    const ready = await FileSystem.getInfoAsync(readyPath);
    if (!ready.exists) {
      // Interrupted downloads leave a file at the target path. Remove it before
      // retrying rather than treating a partial model as a valid cache entry.
      await FileSystem.deleteAsync(directory, { idempotent: true });
      await FileSystem.makeDirectoryAsync(directory, { intermediates: true });
    }
    const modelBase = `https://huggingface.co/${model.hfModelId}/resolve/main`;
    await this.download(`${modelBase}/onnx/model_quantized.onnx`, modelPath, 0, 88, onProgress);
    await this.download(`${modelBase}/tokenizer.json`, tokenizerPath, 88, 100, onProgress);
    const tokenizer = JSON.parse(await FileSystem.readAsStringAsync(tokenizerPath)) as TokenizerFile;
    this.tokenizer = parseTokenizer(tokenizer);
    this.session = await InferenceSession.create(modelPath, {
      executionProviders: ["nnapi", "cpu"],
      graphOptimizationLevel: "all",
      intraOpNumThreads: 2,
    });
    this.loadedModelId = modelId;
    await FileSystem.writeAsStringAsync(readyPath, "ok");
  }

  async generate(modelId: string, texts: string[], onItemProgress?: (done: number, total: number) => void): Promise<number[][]> {
    await this.load(modelId, "");
    if (!this.session || !this.tokenizer) throw new Error("Local embedding model did not initialize.");
    const model = MOBILE_MODELS[modelId];
    const output: number[][] = [];
    for (let index = 0; index < texts.length; index++) {
      const tokens = encodeTokens(texts[index], this.tokenizer, model.maxTokens);
      const ids = new BigInt64Array(model.maxTokens);
      const mask = new BigInt64Array(model.maxTokens);
      const types = new BigInt64Array(model.maxTokens);
      for (let i = 0; i < tokens.length; i++) { ids[i] = BigInt(tokens[i]); mask[i] = 1n; }
      const feeds: Record<string, Tensor> = {
        input_ids: new Tensor(ids, [1, model.maxTokens]),
        attention_mask: new Tensor(mask, [1, model.maxTokens]),
      };
      if (this.session.inputNames.includes("token_type_ids")) {
        feeds.token_type_ids = new Tensor(types, [1, model.maxTokens]);
      }
      const result = await this.session.run(feeds);
      const tensor = result.sentence_embedding ?? result.last_hidden_state ?? result[Object.keys(result)[0]];
      if (!tensor || !(tensor.data instanceof Float32Array)) throw new Error("Local model returned no float embedding output.");
      const dimensions = Array.from(tensor.dims ?? []);
      if (dimensions.length === 2) {
        output.push(normalizeVector(Array.from(tensor.data)));
      } else {
        output.push(
          model.pooling === "cls"
            ? clsPoolAndNormalize(tensor.data, model.maxTokens)
            : meanPoolAndNormalize(tensor.data, tokens.length, model.maxTokens),
        );
      }
      onItemProgress?.(index + 1, texts.length);
    }
    return output;
  }

  async dispose(): Promise<void> { this.session = null; this.tokenizer = null; this.loadedModelId = null; }

  async clearCache(hfModelId: string): Promise<void> {
    await this.dispose();
    const modelId = Object.entries(MOBILE_MODELS).find(([, model]) => model.hfModelId === hfModelId)?.[0];
    if (modelId) await FileSystem.deleteAsync(`${FileSystem.documentDirectory}readany-models/${modelId}`, { idempotent: true });
  }

  private async download(url: string, target: string, start: number, end: number, progress?: (p: number) => void) {
    if ((await FileSystem.getInfoAsync(target)).exists) { progress?.(end); return; }
    const job = FileSystem.createDownloadResumable(url, target, {}, ({ totalBytesWritten, totalBytesExpectedToWrite }) => {
      if (totalBytesExpectedToWrite > 0) progress?.(Math.round(start + ((end - start) * totalBytesWritten) / totalBytesExpectedToWrite));
    });
    let timedOut = false;
    let timeoutId: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        timedOut = true;
        reject(new Error("无法连接模型下载服务器。请检查手机网络或开启可访问 Hugging Face 的 VPN 后重试。"));
      }, DOWNLOAD_TIMEOUT_MS);
    });
    try {
      const result = await Promise.race([job.downloadAsync(), timeout]);
      if (!result) throw new Error("Model download was cancelled.");
    } catch (error) {
      if (timedOut) await job.pauseAsync().catch(() => undefined);
      await FileSystem.deleteAsync(target, { idempotent: true });
      throw error;
    } finally {
      clearTimeout(timeoutId!);
    }
  }
}

function parseTokenizer(file: TokenizerFile): LoadedTokenizer {
  const model = file.model;
  if (!model?.vocab) throw new Error("Downloaded tokenizer is missing its vocabulary.");
  if (model.type?.toLowerCase() === "unigram" && Array.isArray(model.vocab)) {
    const vocab = new Map<string, { id: number; score: number }>();
    for (let id = 0; id < model.vocab.length; id++) {
      const item = model.vocab[id];
      if (Array.isArray(item) && typeof item[0] === "string" && typeof item[1] === "number") {
        vocab.set(item[0], { id, score: item[1] });
      }
    }
    const special = new Map(
      (file.added_tokens ?? [])
        .filter((item) => item.content && typeof item.id === "number")
        .map((item) => [item.content as string, item.id as number]),
    );
    return {
      type: "unigram",
      vocab,
      unkId: model.unk_id ?? special.get("<unk>") ?? 3,
      bosId: special.get("<s>") ?? 0,
      eosId: special.get("</s>") ?? 2,
    };
  }
  if (!Array.isArray(model.vocab)) return { type: "wordpiece", vocab: model.vocab };
  const vocab: Record<string, number> = {};
  for (const item of model.vocab) {
    if (Array.isArray(item) && typeof item[0] === "string" && typeof item[1] === "number") {
      vocab[item[0]] = item[1];
    }
  }
  return { type: "wordpiece", vocab };
}

function encodeTokens(text: string, tokenizer: LoadedTokenizer, maxTokens: number): number[] {
  return tokenizer.type === "unigram"
    ? encodeUnigram(text, tokenizer, maxTokens)
    : encodeWordPiece(text, tokenizer.vocab, maxTokens);
}

function encodeWordPiece(text: string, vocab: Record<string, number>, maxTokens: number): number[] {
  const unk = vocab["[UNK]"] ?? 100, cls = vocab["[CLS]"] ?? 101, sep = vocab["[SEP]"] ?? 102;
  const ids = [cls];
  // BERT's BasicTokenizer surrounds each CJK code point with whitespace before
  // WordPiece. Treating "梅琳娜" as one word makes an English-style tokenizer
  // emit one [UNK] token, which collapses all short Chinese queries together.
  const cjkSeparated = Array.from(text.normalize("NFD"), (char) =>
    isCjk(char) ? ` ${char} ` : char,
  ).join("");
  const words = cjkSeparated.replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? [];
  for (const word of words) {
    let cursor = 0, parts: number[] = [], failed = word.length > 100;
    while (!failed && cursor < word.length) {
      let end = word.length, found: number | undefined;
      while (end > cursor) { const piece = `${cursor ? "##" : ""}${word.slice(cursor, end)}`; if (vocab[piece] !== undefined) { found = vocab[piece]; break; } end--; }
      if (found === undefined) failed = true; else { parts.push(found); cursor = end; }
    }
    ids.push(...(failed ? [unk] : parts));
    if (ids.length >= maxTokens - 1) break;
  }
  ids.push(sep); return ids.slice(0, maxTokens);
}

function encodeUnigram(text: string, tokenizer: LoadedTokenizer & { type: "unigram" }, maxTokens: number): number[] {
  const normalized = `▁${text
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, "▁")}`;
  const chars = Array.from(normalized);
  const best = new Array<number>(chars.length + 1).fill(Number.NEGATIVE_INFINITY);
  const previous = new Array<number>(chars.length + 1).fill(-1);
  const previousToken = new Array<number>(chars.length + 1).fill(-1);
  best[0] = 0;

  for (let start = 0; start < chars.length; start++) {
    if (!Number.isFinite(best[start])) continue;
    let found = false;
    const maxEnd = Math.min(chars.length, start + 48);
    for (let end = start + 1; end <= maxEnd; end++) {
      const piece = chars.slice(start, end).join("");
      const token = tokenizer.vocab.get(piece);
      if (!token) continue;
      found = true;
      const score = best[start] + token.score;
      if (score > best[end]) {
        best[end] = score;
        previous[end] = start;
        previousToken[end] = token.id;
      }
    }
    if (!found && best[start + 1] < best[start] - 20) {
      best[start + 1] = best[start] - 20;
      previous[start + 1] = start;
      previousToken[start + 1] = tokenizer.unkId;
    }
  }

  const pieces: number[] = [];
  for (let cursor = chars.length; cursor > 0; cursor = previous[cursor]) {
    if (previous[cursor] < 0) break;
    pieces.push(previousToken[cursor]);
  }
  pieces.reverse();
  return [tokenizer.bosId, ...pieces, tokenizer.eosId].slice(0, maxTokens);
}

function isCjk(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  return (
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x20000 && code <= 0x2fa1f) ||
    (code >= 0xf900 && code <= 0xfaff)
  );
}

function normalizeVector(values: number[]): number[] {
  let norm = 0;
  for (const value of values) norm += value ** 2;
  norm = Math.sqrt(norm) || 1;
  return values.map((value) => value / norm);
}

function clsPoolAndNormalize(data: Float32Array, sequenceLength: number): number[] {
  const dimension = data.length / sequenceLength;
  if (!Number.isInteger(dimension) || dimension <= 0) throw new Error("Local model returned an invalid embedding shape.");
  return normalizeVector(Array.from(data.subarray(0, dimension)));
}

function meanPoolAndNormalize(data: Float32Array, tokenCount: number, sequenceLength: number): number[] {
  const dimension = data.length / sequenceLength;
  if (!Number.isInteger(dimension) || dimension <= 0) throw new Error("Local model returned an invalid embedding shape.");
  const output = new Array<number>(dimension).fill(0);
  for (let token = 0; token < tokenCount; token++) {
    for (let d = 0; d < dimension; d++) output[d] += data[token * dimension + d];
  }
  for (let d = 0; d < dimension; d++) {
    output[d] /= tokenCount;
  }
  return normalizeVector(output);
}
