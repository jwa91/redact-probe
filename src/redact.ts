import { AutoModelForTokenClassification, AutoTokenizer, env } from '@huggingface/transformers';
import { isPiiCategory, MASK_FOR_CATEGORY, type PiiCategory, type PiiSpan } from './types.ts';

const MODEL_ID = 'openai/privacy-filter';
const ORT_WASM_FACTORY_PATH = 'ort/ort-wasm-simd-threaded.asyncify.mjs';
const ORT_WASM_PATH = 'ort/ort-wasm-simd-threaded.asyncify.wasm';

export type Device = 'webgpu' | 'wasm';

export interface ProgressUpdate {
  readonly status: string;
  readonly name?: string;
  readonly file?: string;
  readonly progress?: number;
  readonly loaded?: number;
  readonly total?: number;
}

// --- Engine state ---------------------------------------------------------

interface Engine {
  readonly tokenizer: CallableFn;
  readonly model: CallableFn & { readonly config: Readonly<Record<string, unknown>> };
  readonly id2label: ReadonlyMap<number, string>;
}

type CallableFn = (...args: unknown[]) => unknown;

let engine: Engine | null = null;
let currentDevice: Device | null = null;

configureTransformersRuntime();

// --- Public API -----------------------------------------------------------

export async function loadModel(
  device: Device,
  onProgress?: (update: ProgressUpdate) => void,
): Promise<void> {
  if (engine && currentDevice === device) return;

  const progress = onProgress
    ? (raw: unknown): void => {
        if (isProgressUpdate(raw)) onProgress(raw);
      }
    : undefined;

  const tokenizerOpts: Record<string, unknown> = {};
  const modelOpts: Record<string, unknown> = { device, dtype: 'q4' };
  if (progress) {
    tokenizerOpts.progress_callback = progress;
    modelOpts.progress_callback = progress;
  }

  const tokenizerRaw = await AutoTokenizer.from_pretrained(MODEL_ID, tokenizerOpts);
  const modelRaw = await AutoModelForTokenClassification.from_pretrained(MODEL_ID, modelOpts);

  const tokenizer = tokenizerRaw as unknown as CallableFn;
  const model = modelRaw as unknown as CallableFn & {
    config: Readonly<Record<string, unknown>>;
  };
  const id2label = extractId2Label(model.config);

  engine = { tokenizer, model, id2label };
  currentDevice = device;
  console.info('[redact-probe] engine ready. labels:', id2label.size, 'device:', device);
}

interface OnnxEnv {
  wasm?: {
    numThreads?: number;
    wasmPaths?: string | { readonly mjs: string; readonly wasm: string };
  };
}

interface ChromeRuntimeLike {
  readonly runtime?: {
    readonly id?: string;
    getURL(path: string): string;
  };
}

function configureTransformersRuntime(): void {
  const onnx = env.backends.onnx as OnnxEnv;
  onnx.wasm ??= {};
  if (!globalThis.crossOriginIsolated) onnx.wasm.numThreads = 1;
  onnx.wasm.wasmPaths = {
    mjs: resolveRuntimeAssetUrl(ORT_WASM_FACTORY_PATH),
    wasm: resolveRuntimeAssetUrl(ORT_WASM_PATH),
  };
}

function resolveRuntimeAssetUrl(assetPath: string): string {
  const runtime = (globalThis as typeof globalThis & { chrome?: ChromeRuntimeLike }).chrome
    ?.runtime;
  if (runtime?.id) return runtime.getURL(assetPath);
  return `/${assetPath}`;
}

export async function detectPii(text: string): Promise<PiiSpan[]> {
  if (!engine) throw new Error('Model not loaded. Call loadModel() first.');
  const { tokenizer, model, id2label } = engine;

  // Ask for native offsets in case the tokenizer supports them, then fall back
  // to deriving offsets from the token IDs. Transformers.js 4.2 ignores
  // `return_offsets_mapping`, so the fallback is the path used today.
  const encoded = (await tokenizer(text, {
    return_offsets_mapping: true,
    padding: false,
    truncation: true,
  })) as Record<string, unknown>;

  const offsets = resolveOffsets(tokenizer, text, encoded);
  console.info(
    '[redact-probe] encoded keys:',
    Object.keys(encoded),
    'offsets:',
    offsets ? offsets.length : 'none',
  );

  if (!offsets) {
    throw new Error('Tokenizer did not return offset_mapping. Cannot align tokens to characters.');
  }

  // Forward pass. Extra keys (like offset_mapping) are ignored by the model.
  const output = (await model(encoded)) as { logits?: unknown };
  const logits = output.logits;
  if (!isTensor(logits)) throw new Error('Model output missing logits tensor');

  const dims = logits.dims;
  if (dims.length !== 3) throw new Error(`Unexpected logits shape: ${JSON.stringify(dims)}`);
  const seqLen = dims[1] ?? 0;
  const numClasses = dims[2] ?? 0;
  const data = logits.data;

  console.info('[redact-probe] logits dims:', dims, 'seqLen:', seqLen, 'numClasses:', numClasses);

  const tokenLabels: TokenLabel[] = [];
  for (let t = 0; t < seqLen; t++) {
    const rowStart = t * numClasses;
    let maxIdx = 0;
    let maxVal = Number.NEGATIVE_INFINITY;
    for (let c = 0; c < numClasses; c++) {
      const v = data[rowStart + c];
      if (v === undefined) continue;
      if (v > maxVal) {
        maxVal = v;
        maxIdx = c;
      }
    }
    const score = softmaxAt(data, rowStart, numClasses, maxIdx);
    const label = id2label.get(maxIdx) ?? 'O';
    tokenLabels.push({ label, score, tokenIdx: t });
  }

  const spans = mergeBioesToSpans(text, tokenLabels, offsets);
  console.info('[redact-probe] normalized spans:', spans);
  return spans;
}

export function applyRedaction(text: string, spans: readonly PiiSpan[]): string {
  // Dedup overlapping spans first so index-based slicing is safe.
  const dedup = mergeOverlapping(spans);
  const sorted = [...dedup].sort((a, b) => b.start - a.start);
  let out = text;
  for (const span of sorted) {
    out = out.slice(0, span.start) + MASK_FOR_CATEGORY[span.category] + out.slice(span.end);
  }
  return out;
}

// --- Internal types -------------------------------------------------------

interface TokenLabel {
  readonly label: string;
  readonly score: number;
  readonly tokenIdx: number;
}

type Offset = readonly [number, number];

interface TensorLike {
  readonly data: ArrayLike<number>;
  readonly dims: readonly number[];
}

// --- Internal: model config -----------------------------------------------

function extractId2Label(config: Readonly<Record<string, unknown>>): ReadonlyMap<number, string> {
  const raw = config.id2label ?? config.id_to_label;
  if (!raw || typeof raw !== 'object') {
    throw new Error('Model config is missing id2label');
  }
  const result = new Map<number, string>();
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const idx = Number.parseInt(k, 10);
    if (!Number.isFinite(idx)) continue;
    if (typeof v !== 'string') continue;
    result.set(idx, v);
  }
  if (result.size === 0) throw new Error('id2label map is empty');
  return result;
}

// --- Internal: offset extraction ------------------------------------------

function extractOffsets(encoded: Record<string, unknown>): Offset[] | null {
  // Transformers.js may use either `offset_mapping` or `offsets`, and either a
  // Tensor or a nested array. Normalize to a flat [start, end][] over the
  // single batch.
  for (const key of ['offset_mapping', 'offsets']) {
    const value = encoded[key];
    if (!value) continue;

    if (isTensor(value)) {
      const dims = value.dims;
      // Expect [1, T, 2] or [T, 2]
      if (dims.length === 3 && dims[2] === 2) {
        const seqLen = dims[1] ?? 0;
        return readOffsetRows(value.data, seqLen);
      }
      if (dims.length === 2 && dims[1] === 2) {
        const seqLen = dims[0] ?? 0;
        return readOffsetRows(value.data, seqLen);
      }
      continue;
    }

    if (Array.isArray(value)) {
      // Batched: [[[s,e], ...]], or flat: [[s,e], ...]
      const first = value[0];
      if (Array.isArray(first) && Array.isArray((first as unknown[])[0])) {
        return (first as unknown[]).map(toOffset);
      }
      return (value as unknown[]).map(toOffset);
    }
  }
  return null;
}

function resolveOffsets(
  tokenizer: CallableFn,
  text: string,
  encoded: Record<string, unknown>,
): Offset[] | null {
  const nativeOffsets = extractOffsets(encoded);
  if (nativeOffsets) return nativeOffsets;

  const inputIds = extractInputIds(encoded);
  if (!inputIds || !hasDecoder(tokenizer)) return null;

  return deriveOffsetsFromDecodedTokens(text, inputIds, tokenizer);
}

function extractInputIds(encoded: Record<string, unknown>): number[] | null {
  const value = encoded.input_ids;
  if (!value) return null;

  if (isTensor(value)) {
    const dims = value.dims;
    if (dims.length === 2) {
      const seqLen = dims[1] ?? 0;
      return readNumericRows(value.data, seqLen);
    }
    if (dims.length === 1) {
      const seqLen = dims[0] ?? 0;
      return readNumericRows(value.data, seqLen);
    }
    return null;
  }

  if (Array.isArray(value)) {
    const first = value[0];
    if (Array.isArray(first)) return first.map(toFiniteNumber);
    return value.map(toFiniteNumber);
  }

  return null;
}

function readNumericRows(data: ArrayLike<unknown>, length: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < length; i++) {
    result.push(toFiniteNumber(data[i]));
  }
  return result;
}

function toFiniteNumber(value: unknown): number {
  const numeric = typeof value === 'bigint' ? Number(value) : Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function toOptionalNumber(value: unknown): number | null {
  const numeric = typeof value === 'bigint' ? Number(value) : Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

interface DecoderLike {
  readonly all_special_ids?: readonly unknown[];
  decode(tokenIds: readonly number[], options?: Record<string, unknown>): string;
}

function hasDecoder(value: unknown): value is CallableFn & DecoderLike {
  return (
    typeof value === 'function' && typeof (value as { decode?: unknown }).decode === 'function'
  );
}

function deriveOffsetsFromDecodedTokens(
  text: string,
  inputIds: readonly number[],
  tokenizer: DecoderLike,
): Offset[] {
  const specialIds = new Set(
    (tokenizer.all_special_ids ?? []).map(toOptionalNumber).filter((id) => id !== null),
  );

  const offsets: Offset[] = [];
  let cursor = 0;

  for (const tokenId of inputIds) {
    if (specialIds.has(tokenId)) {
      offsets.push([0, 0]);
      continue;
    }

    const piece = tokenizer.decode([tokenId], {
      skip_special_tokens: true,
      clean_up_tokenization_spaces: false,
    });

    if (!piece) {
      offsets.push([0, 0]);
      continue;
    }

    const aligned = findPieceOffset(text, piece, cursor);
    if (!aligned) {
      console.warn('[redact-probe] could not align token to text:', { tokenId, piece, cursor });
      offsets.push([0, 0]);
      continue;
    }

    offsets.push(aligned);
    cursor = aligned[1];
  }

  return offsets;
}

function findPieceOffset(text: string, piece: string, cursor: number): Offset | null {
  const exactStart = text.indexOf(piece, cursor);
  if (exactStart >= 0) return [exactStart, exactStart + piece.length];

  const trimmed = piece.trim();
  if (trimmed.length === 0) return null;

  const trimmedStart = text.indexOf(trimmed, cursor);
  if (trimmedStart >= 0) return [trimmedStart, trimmedStart + trimmed.length];

  return null;
}

function readOffsetRows(data: ArrayLike<number>, seqLen: number): Offset[] {
  const result: Offset[] = [];
  for (let t = 0; t < seqLen; t++) {
    const s = Number(data[t * 2] ?? 0);
    const e = Number(data[t * 2 + 1] ?? 0);
    result.push([s, e] as const);
  }
  return result;
}

function toOffset(pair: unknown): Offset {
  if (!Array.isArray(pair)) return [0, 0];
  const [s, e] = pair as [unknown, unknown];
  return [Number(s) || 0, Number(e) || 0] as const;
}

// --- Internal: BIOES → spans ----------------------------------------------

function mergeBioesToSpans(
  text: string,
  labels: readonly TokenLabel[],
  offsets: readonly Offset[],
): PiiSpan[] {
  const spans: PiiSpan[] = [];
  let current: { cat: PiiCategory; start: number; end: number; scores: number[] } | null = null;

  const flush = (): void => {
    if (!current) return;
    const avg = current.scores.reduce((a, b) => a + b, 0) / current.scores.length;
    const [start, end] = trimSpanWhitespace(text, current.start, current.end);
    if (end <= start) {
      current = null;
      return;
    }
    spans.push({
      category: current.cat,
      start,
      end,
      text: text.slice(start, end),
      score: avg,
    });
    current = null;
  };

  for (let i = 0; i < labels.length; i++) {
    const token = labels[i];
    const offset = offsets[i];
    if (!token || !offset) continue;

    const [start, end] = offset;
    // Special tokens ([CLS], [SEP], padding) have empty offsets.
    if (end <= start) {
      flush();
      continue;
    }

    const bio = bioPrefix(token.label);
    const cat = stripBioPrefix(token.label);

    if (!cat) {
      flush();
      continue;
    }

    if (current !== null && current.cat === cat && bio !== 'B' && bio !== 'S') {
      current.end = end;
      current.scores.push(token.score);
    } else {
      flush();
      current = { cat, start, end, scores: [token.score] };
    }

    if (bio === 'E' || bio === 'S') flush();
  }
  flush();
  return spans;
}

function trimSpanWhitespace(text: string, start: number, end: number): Offset {
  let trimmedStart = start;
  let trimmedEnd = end;
  while (trimmedStart < trimmedEnd && /\s/.test(text[trimmedStart] ?? '')) trimmedStart++;
  while (trimmedEnd > trimmedStart && /\s/.test(text[trimmedEnd - 1] ?? '')) trimmedEnd--;
  return [trimmedStart, trimmedEnd];
}

function bioPrefix(label: string): 'B' | 'I' | 'O' | 'E' | 'S' | null {
  const match = /^([BIOES])-/.exec(label);
  if (!match) return null;
  const prefix = match[1];
  if (prefix === 'B' || prefix === 'I' || prefix === 'O' || prefix === 'E' || prefix === 'S') {
    return prefix;
  }
  return null;
}

function stripBioPrefix(label: string): PiiCategory | null {
  const stripped = label.replace(/^[BIOES]-/, '');
  return isPiiCategory(stripped) ? stripped : null;
}

// --- Internal: overlap merge for applyRedaction ---------------------------

function mergeOverlapping(spans: readonly PiiSpan[]): PiiSpan[] {
  if (spans.length === 0) return [];
  // Sort by start asc, then by score desc so the winner of an overlap is the
  // higher-confidence span.
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.score - a.score);
  const result: PiiSpan[] = [];
  for (const span of sorted) {
    const last = result[result.length - 1];
    if (last && span.start < last.end) continue;
    result.push(span);
  }
  return result;
}

// --- Internal: runtime narrowing ------------------------------------------

function isTensor(value: unknown): value is TensorLike {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as { data?: unknown; dims?: unknown };
  if (!Array.isArray(v.dims)) return false;
  const data = v.data;
  if (data == null) return false;
  // Accept typed arrays or plain arrays.
  return typeof data === 'object' && 'length' in (data as object);
}

function isProgressUpdate(value: unknown): value is ProgressUpdate {
  if (typeof value !== 'object' || value === null) return false;
  return typeof (value as { status?: unknown }).status === 'string';
}

function softmaxAt(
  data: ArrayLike<number>,
  rowStart: number,
  numClasses: number,
  targetIdx: number,
): number {
  let maxLogit = Number.NEGATIVE_INFINITY;
  for (let c = 0; c < numClasses; c++) {
    const v = data[rowStart + c];
    if (v === undefined) continue;
    if (v > maxLogit) maxLogit = v;
  }
  let sum = 0;
  for (let c = 0; c < numClasses; c++) {
    const v = data[rowStart + c];
    if (v === undefined) continue;
    sum += Math.exp(v - maxLogit);
  }
  const target = data[rowStart + targetIdx];
  if (target === undefined || sum === 0) return 0;
  return Math.exp(target - maxLogit) / sum;
}
