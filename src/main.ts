import { applyRedaction, type Device, detectPii, loadModel } from './redact.ts';
import { MASK_FOR_CATEGORY, type PiiSpan } from './types.ts';

const SAMPLE_TEXT = `Hi team,

Wrapping up the Q3 review on 15 March 2026. Here's my contact info so you can
loop me in directly:

  name: Alice Smith
  email: alice.smith@acme-corp.com
  phone: (555) 123-4567
  address: 742 Evergreen Terrace, Springfield, IL 62704

Use the staging API key sk-proj-abc123xyz456 to test the new pipeline.
Dashboard is at https://internal.acme-corp.com/admin/dashboard.
Reimbursements go to account 4532-1234-5678-9010.

Thanks,
Alice`;

const els = {
  input: getEl<HTMLTextAreaElement>('input'),
  output: getEl<HTMLPreElement>('output'),
  spans: getEl<HTMLOListElement>('spans'),
  run: getEl<HTMLButtonElement>('run'),
  load: getEl<HTMLButtonElement>('load'),
  device: getEl<HTMLSelectElement>('device'),
  modelStatus: getEl<HTMLSpanElement>('model-status'),
  loadTime: getEl<HTMLSpanElement>('load-time'),
  inferenceTime: getEl<HTMLSpanElement>('inference-time'),
} as const;

els.input.value = SAMPLE_TEXT;

els.run.addEventListener('click', () => {
  void runRedaction();
});

els.load.addEventListener('click', () => {
  void preloadModel();
});

els.device.addEventListener('change', () => {
  // Switching device requires re-loading the model.
  els.modelStatus.textContent = 'not loaded (device changed)';
  els.loadTime.textContent = '—';
});

async function preloadModel(): Promise<void> {
  els.load.disabled = true;
  try {
    const device = currentDevice();
    const elapsed = await timed(() => loadWithStatus(device));
    els.loadTime.textContent = `${formatMs(elapsed)} on ${device}`;
  } catch (err) {
    reportError(err);
  } finally {
    els.load.disabled = false;
  }
}

async function runRedaction(): Promise<void> {
  els.run.disabled = true;
  try {
    const device = currentDevice();
    const loadElapsed = await timed(() => loadWithStatus(device));
    if (loadElapsed > 0) els.loadTime.textContent = `${formatMs(loadElapsed)} on ${device}`;

    const text = els.input.value;
    const spans: PiiSpan[] = [];
    const inferElapsed = await timed(async () => {
      const result = await detectPii(text);
      spans.push(...result);
    });

    els.inferenceTime.textContent = `${formatMs(inferElapsed)} (${spans.length} span${spans.length === 1 ? '' : 's'})`;
    renderSpans(spans);
    renderRedacted(text, spans);
  } catch (err) {
    reportError(err);
  } finally {
    els.run.disabled = false;
  }
}

async function loadWithStatus(device: Device): Promise<void> {
  els.modelStatus.textContent = `loading on ${device}...`;
  await loadModel(device, (p) => {
    if (p.status === 'progress' && typeof p.progress === 'number' && p.file) {
      els.modelStatus.textContent = `${p.file} ${p.progress.toFixed(0)}%`;
    } else if (p.status === 'ready' || p.status === 'done') {
      els.modelStatus.textContent = `ready on ${device}`;
    } else if (p.status === 'initiate' && p.file) {
      els.modelStatus.textContent = `fetching ${p.file}`;
    }
  });
  els.modelStatus.textContent = `ready on ${device}`;
}

function renderSpans(spans: readonly PiiSpan[]): void {
  els.spans.innerHTML = '';
  for (const span of spans) {
    const li = document.createElement('li');

    const cat = document.createElement('span');
    cat.className = 'cat';
    cat.dataset.cat = span.category;
    cat.textContent = span.category.replace('private_', '').replace('_', ' ');

    const text = document.createElement('span');
    text.className = 'text';
    text.textContent = span.text;

    const score = document.createElement('span');
    score.className = 'score';
    score.textContent = span.score.toFixed(2);

    li.append(cat, text, score);
    els.spans.append(li);
  }
}

function renderRedacted(text: string, spans: readonly PiiSpan[]): void {
  els.output.innerHTML = '';
  if (spans.length === 0) {
    els.output.textContent = text;
    return;
  }
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  let cursor = 0;
  for (const span of sorted) {
    if (span.start < cursor) continue; // skip overlapping span
    if (span.start > cursor) {
      els.output.append(document.createTextNode(text.slice(cursor, span.start)));
    }
    const mask = document.createElement('span');
    mask.className = 'mask';
    mask.textContent = MASK_FOR_CATEGORY[span.category];
    mask.title = `${span.category}: "${span.text}" (${span.score.toFixed(2)})`;
    els.output.append(mask);
    cursor = span.end;
  }
  if (cursor < text.length) {
    els.output.append(document.createTextNode(text.slice(cursor)));
  }

  // Also expose the plain redacted string for copy/paste verification.
  const fullRedacted = applyRedaction(text, spans);
  els.output.dataset.redacted = fullRedacted;
}

function currentDevice(): Device {
  const value = els.device.value;
  if (value === 'webgpu' || value === 'wasm') return value;
  return 'wasm';
}

async function timed(fn: () => Promise<void>): Promise<number> {
  const t0 = performance.now();
  await fn();
  return performance.now() - t0;
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms.toFixed(0)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

function reportError(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  console.error(err);
  els.output.textContent = `Error: ${message}`;
  els.modelStatus.textContent = 'error';
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Element #${id} not found`);
  return el as T;
}
