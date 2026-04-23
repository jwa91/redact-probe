import { applyRedaction, type Device, detectPii, loadModel } from '../redact.ts';
import type { PiiSpan } from '../types.ts';
import { isPreloadModelMessage, type PreloadModelResponse } from './messages.ts';
import { isHostAllowed, parseSettings, readSettings, SETTINGS_KEY } from './settings.ts';

type InsertMode = 'redacted' | 'original';

interface PasteTarget {
  insert(text: string): void;
}

interface NoticeActions {
  readonly redact?: () => void;
  readonly original?: () => void;
  readonly cancel?: () => void;
}

let loadPromise: Promise<Device> | null = null;
let noticeHost: HTMLElement | null = null;
let pageAllowed = false;
let latestPasteId = 0;

void refreshPageAllowed();
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  const change = changes[SETTINGS_KEY];
  if (!change) return;
  pageAllowed = isHostAllowed(window.location.hostname, parseSettings(change.newValue));
  if (!pageAllowed) dismissNotice();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!isPreloadModelMessage(message)) return false;

  void preloadModelForPage().then(sendResponse);
  return true;
});

document.addEventListener(
  'paste',
  (event) => {
    void handlePaste(event);
  },
  true,
);

async function handlePaste(event: ClipboardEvent): Promise<void> {
  if (!pageAllowed) return;
  if (event.defaultPrevented) return;

  const text = event.clipboardData?.getData('text/plain') ?? '';
  if (text.length === 0) return;

  const target = capturePasteTarget(event.target);
  if (!target) return;

  event.preventDefault();
  const pasteId = ++latestPasteId;

  renderNotice({
    title: 'Scanning paste',
    body: 'Loading local privacy model...',
    busy: true,
    actions: {
      cancel: () => dismissNotice(),
    },
  });

  try {
    const device = await ensureModelLoaded();
    if (pasteId !== latestPasteId) return;

    renderNotice({
      title: 'Scanning paste',
      body: `Checking text on ${device}...`,
      busy: true,
      actions: {
        cancel: () => dismissNotice(),
      },
    });

    const spans = await detectPii(text);
    if (pasteId !== latestPasteId) return;

    if (spans.length === 0) {
      target.insert(text);
      renderNotice({
        title: 'Paste inserted',
        body: 'No sensitive spans were detected.',
        timeoutMs: 1800,
      });
      return;
    }

    const redacted = applyRedaction(text, spans);
    renderDecision(text, redacted, spans, target);
  } catch (err) {
    const message = formatError(err);
    console.error('[redact-before-paste] scan failed', err);
    renderNotice({
      title: 'Scan failed',
      body: `The local model could not check this paste. ${message}`,
      actions: {
        original: () => insertAndClose(target, text, 'original'),
        cancel: () => dismissNotice(),
      },
    });
  }
}

async function preloadModelForPage(): Promise<PreloadModelResponse> {
  await refreshPageAllowed();

  if (!pageAllowed) {
    return { ok: false, error: 'This site is not allowed yet.' };
  }

  renderNotice({
    title: 'Preloading model',
    body: 'Loading local privacy model...',
    busy: true,
    actions: {
      cancel: () => dismissNotice(),
    },
  });

  try {
    const device = await ensureModelLoaded();
    renderNotice({
      title: 'Model ready',
      body: `Paste scanning is warmed up on ${device}.`,
      timeoutMs: 2200,
    });
    return { ok: true, device };
  } catch (err) {
    const message = formatError(err);
    console.error('[redact-before-paste] preload failed', err);
    renderNotice({
      title: 'Preload failed',
      body: message,
      actions: {
        cancel: () => dismissNotice(),
      },
    });
    return { ok: false, error: message };
  }
}

async function refreshPageAllowed(): Promise<void> {
  try {
    pageAllowed = isHostAllowed(window.location.hostname, await readSettings());
  } catch (err) {
    pageAllowed = false;
    console.warn('[redact-before-paste] could not read allowlist settings', err);
  }
}

async function ensureModelLoaded(): Promise<Device> {
  if (!loadPromise) {
    loadPromise = loadPreferredDevice().catch((err) => {
      loadPromise = null;
      throw err;
    });
  }
  return loadPromise;
}

async function loadPreferredDevice(): Promise<Device> {
  if ('gpu' in navigator) {
    try {
      await loadModel('webgpu');
      return 'webgpu';
    } catch (err) {
      console.warn('[redact-before-paste] WebGPU load failed, falling back to WASM', err);
    }
  }

  await loadModel('wasm');
  return 'wasm';
}

function renderDecision(
  original: string,
  redacted: string,
  spans: readonly PiiSpan[],
  target: PasteTarget,
): void {
  const categories = [...new Set(spans.map((span) => span.category))].map(formatCategory);
  const preview = truncateMiddle(redacted.replace(/\s+/g, ' '), 180);

  renderNotice({
    title: 'Sensitive text found',
    body: `${spans.length} span${spans.length === 1 ? '' : 's'}: ${categories.join(', ')}`,
    preview,
    actions: {
      redact: () => insertAndClose(target, redacted, 'redacted'),
      original: () => insertAndClose(target, original, 'original'),
      cancel: () => dismissNotice(),
    },
  });
}

function insertAndClose(target: PasteTarget, text: string, mode: InsertMode): void {
  target.insert(text);
  renderNotice({
    title: mode === 'redacted' ? 'Redacted paste inserted' : 'Original paste inserted',
    body: mode === 'redacted' ? 'Sensitive spans were replaced.' : 'Inserted without redaction.',
    timeoutMs: 1800,
  });
}

function capturePasteTarget(rawTarget: EventTarget | null): PasteTarget | null {
  const target = rawTarget instanceof Element ? rawTarget : null;
  if (!target) return null;

  if (target instanceof HTMLTextAreaElement) return captureTextControl(target);
  if (target instanceof HTMLInputElement && isEditableTextInput(target)) {
    return captureTextControl(target);
  }

  const editable = target.closest<HTMLElement>('[contenteditable=""], [contenteditable="true"]');
  if (editable?.isContentEditable) return captureContentEditable(editable);

  return null;
}

function isEditableTextInput(input: HTMLInputElement): boolean {
  if (input.readOnly || input.disabled) return false;
  return ['email', 'number', 'search', 'tel', 'text', 'url'].includes(input.type);
}

function captureTextControl(input: HTMLInputElement | HTMLTextAreaElement): PasteTarget {
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;

  return {
    insert(text: string): void {
      input.focus();
      input.setRangeText(text, start, end, 'end');
      input.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          composed: true,
          data: text,
          inputType: 'insertFromPaste',
        }),
      );
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
  };
}

function captureContentEditable(editable: HTMLElement): PasteTarget | null {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0) return null;

  const range = selection.getRangeAt(0).cloneRange();
  if (!editable.contains(range.commonAncestorContainer)) return null;

  return {
    insert(text: string): void {
      editable.focus();
      selection.removeAllRanges();
      selection.addRange(range);
      range.deleteContents();

      const textNode = document.createTextNode(text);
      range.insertNode(textNode);
      range.setStartAfter(textNode);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);

      editable.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          composed: true,
          data: text,
          inputType: 'insertFromPaste',
        }),
      );
    },
  };
}

function renderNotice(options: {
  readonly title: string;
  readonly body: string;
  readonly preview?: string;
  readonly busy?: boolean;
  readonly timeoutMs?: number;
  readonly actions?: NoticeActions;
}): void {
  const host = ensureNoticeHost();
  const root = host.shadowRoot;
  if (!root) return;

  const actions = options.actions;
  const actionHtml = actions
    ? `<div class="actions">
        ${actions.redact ? '<button type="button" data-action="redact" class="primary">Redact</button>' : ''}
        ${actions.original ? '<button type="button" data-action="original">Paste original</button>' : ''}
        ${actions.cancel ? '<button type="button" data-action="cancel" class="ghost">Cancel</button>' : ''}
      </div>`
    : '';

  root.innerHTML = `
    <style>${noticeCss}</style>
    <section class="notice" role="dialog" aria-live="polite" aria-label="${escapeAttr(options.title)}">
      <div class="heading">
        ${options.busy ? '<span class="spinner" aria-hidden="true"></span>' : ''}
        <strong>${escapeHtml(options.title)}</strong>
      </div>
      <p>${escapeHtml(options.body)}</p>
      ${options.preview ? `<pre>${escapeHtml(options.preview)}</pre>` : ''}
      ${actionHtml}
    </section>
  `;

  root
    .querySelector('[data-action="redact"]')
    ?.addEventListener('click', () => actions?.redact?.());
  root
    .querySelector('[data-action="original"]')
    ?.addEventListener('click', () => actions?.original?.());
  root
    .querySelector('[data-action="cancel"]')
    ?.addEventListener('click', () => actions?.cancel?.());

  if (options.timeoutMs) {
    window.setTimeout(() => {
      if (noticeHost === host) dismissNotice();
    }, options.timeoutMs);
  }
}

function ensureNoticeHost(): HTMLElement {
  if (noticeHost?.isConnected) return noticeHost;

  noticeHost = document.createElement('redact-before-paste');
  noticeHost.attachShadow({ mode: 'open' });
  const parent = document.body ?? document.documentElement;
  parent.append(noticeHost);
  return noticeHost;
}

function dismissNotice(): void {
  noticeHost?.remove();
  noticeHost = null;
}

function formatCategory(category: string): string {
  return category.replace(/^private_/, '').replaceAll('_', ' ');
}

function truncateMiddle(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  const half = Math.floor((maxLength - 5) / 2);
  return `${value.slice(0, half)} ... ${value.slice(value.length - half)}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => htmlEscapes[char] ?? char);
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replaceAll('`', '&#96;');
}

function formatError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return truncateMiddle(message.replace(/\s+/g, ' '), 180);
}

const htmlEscapes: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const noticeCss = `
  :host {
    all: initial;
    position: fixed;
    right: 18px;
    bottom: 18px;
    z-index: 2147483647;
    color-scheme: light dark;
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }

  .notice {
    width: min(380px, calc(100vw - 36px));
    box-sizing: border-box;
    padding: 14px;
    border: 1px solid color-mix(in srgb, CanvasText 18%, transparent);
    border-radius: 8px;
    background: Canvas;
    color: CanvasText;
    box-shadow: 0 18px 46px rgb(0 0 0 / 22%);
  }

  .heading {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 22px;
    font-size: 14px;
    line-height: 1.35;
  }

  p {
    margin: 8px 0 0;
    color: color-mix(in srgb, CanvasText 74%, transparent);
    font-size: 13px;
    line-height: 1.45;
  }

  pre {
    box-sizing: border-box;
    max-height: 120px;
    margin: 10px 0 0;
    padding: 10px;
    overflow: auto;
    white-space: pre-wrap;
    word-break: break-word;
    border: 1px solid color-mix(in srgb, CanvasText 12%, transparent);
    border-radius: 6px;
    background: color-mix(in srgb, CanvasText 5%, Canvas);
    color: CanvasText;
    font: 12px/1.45 ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 12px;
  }

  button {
    appearance: none;
    min-height: 32px;
    padding: 0 10px;
    border: 1px solid color-mix(in srgb, CanvasText 18%, transparent);
    border-radius: 6px;
    background: color-mix(in srgb, CanvasText 6%, Canvas);
    color: CanvasText;
    font: 600 12px/1 ui-sans-serif, system-ui, sans-serif;
    cursor: pointer;
  }

  button:hover {
    background: color-mix(in srgb, CanvasText 10%, Canvas);
  }

  button.primary {
    border-color: #0f766e;
    background: #0f766e;
    color: white;
  }

  button.primary:hover {
    background: #115e59;
  }

  button.ghost {
    background: transparent;
  }

  .spinner {
    width: 14px;
    height: 14px;
    box-sizing: border-box;
    border: 2px solid color-mix(in srgb, CanvasText 20%, transparent);
    border-top-color: #0f766e;
    border-radius: 50%;
    animation: spin 900ms linear infinite;
  }

  @keyframes spin {
    to {
      transform: rotate(1turn);
    }
  }
`;
