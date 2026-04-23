import { PRELOAD_MODEL_MESSAGE, type PreloadModelResponse } from './messages.ts';
import {
  addAllowedHost,
  type ExtensionSettings,
  isHostAllowed,
  normalizeHostInput,
  readSettings,
  removeAllowedHost,
} from './settings.ts';

interface PopupState {
  readonly currentHost: string | null;
  readonly error: string | null;
  readonly preloading: boolean;
  readonly preloadStatus: string | null;
  readonly settings: ExtensionSettings;
}

const app = getEl('app');

void init();

async function init(): Promise<void> {
  const [currentHost, settings] = await Promise.all([getCurrentHost(), readSettings()]);
  render({ currentHost, settings, error: null, preloading: false, preloadStatus: null });
}

function render(state: PopupState): void {
  const currentAllowed = state.currentHost
    ? isHostAllowed(state.currentHost, state.settings)
    : false;

  app.replaceChildren(
    el('style', {}, popupCss),
    header(),
    currentSitePanel(state, currentAllowed),
    addSiteForm(state.error),
    allowedSitesList(state.settings.allowedHosts),
  );
}

function header(): HTMLElement {
  return el(
    'section',
    { className: 'hero' },
    el('div', { className: 'mark', ariaHidden: 'true' }, 'R'),
    el(
      'div',
      {},
      el('h1', {}, 'Redact Before Paste'),
      el('p', {}, 'Only scans paste events on allowed sites.'),
    ),
  );
}

function currentSitePanel(state: PopupState, currentAllowed: boolean): HTMLElement {
  const currentHost = state.currentHost;
  const title = currentHost ?? 'Unsupported page';
  const body = currentHost
    ? currentAllowed
      ? 'Paste scanning is enabled here.'
      : 'Paste scanning is off here.'
    : 'Open a website tab to allow it.';

  return el(
    'section',
    { className: 'panel' },
    el(
      'span',
      { className: currentAllowed ? 'status on' : 'status' },
      currentAllowed ? 'Allowed' : 'Off',
    ),
    el('h2', {}, title),
    el('p', {}, body),
    currentHost
      ? el(
          'button',
          {
            className: currentAllowed ? 'button danger' : 'button primary',
            type: 'button',
            onclick: () => {
              void toggleCurrentSite(currentHost, currentAllowed);
            },
          },
          currentAllowed ? 'Remove this site' : 'Allow this site',
        )
      : null,
    currentHost && currentAllowed
      ? el(
          'button',
          {
            className: 'button',
            disabled: state.preloading,
            type: 'button',
            onclick: () => {
              void preloadCurrentPage(state);
            },
          },
          state.preloading ? 'Preloading...' : 'Preload model',
        )
      : null,
    state.preloadStatus ? el('p', { className: 'preload-status' }, state.preloadStatus) : null,
  );
}

function addSiteForm(error: string | null): HTMLElement {
  const input = el('input', {
    autocomplete: 'off',
    id: 'site-input',
    placeholder: 'chatgpt.com',
    type: 'text',
  }) as HTMLInputElement;

  const form = el(
    'form',
    {
      className: 'add',
      onsubmit: (event: Event) => {
        event.preventDefault();
        void addManualSite(input.value);
      },
    },
    el('label', { htmlFor: 'site-input' }, 'Add website'),
    el(
      'div',
      { className: 'row' },
      input,
      el('button', { className: 'button', type: 'submit' }, 'Add'),
    ),
    error ? el('p', { className: 'error' }, error) : null,
  );

  return form;
}

function allowedSitesList(allowedHosts: readonly string[]): HTMLElement {
  const list = el('ul', { className: 'sites' });

  if (allowedHosts.length === 0) {
    list.append(el('li', { className: 'empty' }, 'No allowed sites yet.'));
  } else {
    for (const host of allowedHosts) {
      list.append(
        el(
          'li',
          {},
          el('span', {}, host),
          el(
            'button',
            {
              ariaLabel: `Remove ${host}`,
              className: 'icon-button',
              type: 'button',
              onclick: () => {
                void removeSite(host);
              },
            },
            'x',
          ),
        ),
      );
    }
  }

  return el('section', { className: 'panel list' }, el('h2', {}, 'Allowed sites'), list);
}

async function toggleCurrentSite(host: string, currentlyAllowed: boolean): Promise<void> {
  const settings = currentlyAllowed ? await removeAllowedHost(host) : await addAllowedHost(host);
  render({ currentHost: host, settings, error: null, preloading: false, preloadStatus: null });
}

async function addManualSite(input: string): Promise<void> {
  const currentHost = await getCurrentHost();
  try {
    const settings = await addAllowedHost(input);
    render({ currentHost, settings, error: null, preloading: false, preloadStatus: null });
  } catch (err) {
    const settings = await readSettings();
    render({
      currentHost,
      settings,
      error: err instanceof Error ? err.message : 'Could not add that website.',
      preloading: false,
      preloadStatus: null,
    });
  }
}

async function removeSite(host: string): Promise<void> {
  const [currentHost, settings] = await Promise.all([getCurrentHost(), removeAllowedHost(host)]);
  render({ currentHost, settings, error: null, preloading: false, preloadStatus: null });
}

async function preloadCurrentPage(state: PopupState): Promise<void> {
  render({ ...state, preloading: true, preloadStatus: 'Loading in the active tab...' });

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (typeof tab?.id !== 'number') throw new Error('No active tab was found.');

    const response = await chrome.tabs.sendMessage<PreloadModelResponse>(tab.id, {
      type: PRELOAD_MODEL_MESSAGE,
    });

    if (!response.ok) throw new Error(response.error ?? 'The active page could not preload.');

    const settings = await readSettings();
    render({
      currentHost: state.currentHost,
      settings,
      error: null,
      preloading: false,
      preloadStatus: `Ready on ${response.device ?? 'this page'}.`,
    });
  } catch (err) {
    const settings = await readSettings();
    render({
      currentHost: state.currentHost,
      settings,
      error: null,
      preloading: false,
      preloadStatus: `Preload failed: ${formatError(err)}`,
    });
  }
}

async function getCurrentHost(): Promise<string | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const url = tab?.url ?? tab?.pendingUrl;
  return url ? normalizeHostInput(url) : null;
}

function getEl(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Element #${id} not found`);
  return element;
}

function formatError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.replace(/\s+/g, ' ').slice(0, 180);
}

type Child = HTMLElement | Text | string | null | undefined;

function el<K extends keyof HTMLElementTagNameMap>(
  tagName: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tagName);

  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined) continue;
    if (key === 'className') {
      element.className = String(value);
    } else if (key === 'ariaHidden') {
      element.setAttribute('aria-hidden', String(value));
    } else if (key === 'ariaLabel') {
      element.setAttribute('aria-label', String(value));
    } else if (key.startsWith('on') && typeof value === 'function') {
      element.addEventListener(key.slice(2).toLowerCase(), value as EventListener);
    } else if (key in element) {
      (element as unknown as Record<string, unknown>)[key] = value;
    } else {
      element.setAttribute(key, String(value));
    }
  }

  for (const child of children) {
    if (child === null || child === undefined) continue;
    element.append(child instanceof Node ? child : document.createTextNode(child));
  }

  return element;
}

const popupCss = `
  :root {
    color-scheme: light dark;
    font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  }

  body {
    width: 360px;
    margin: 0;
    background: Canvas;
    color: CanvasText;
  }

  #app {
    box-sizing: border-box;
    display: grid;
    gap: 12px;
    padding: 14px;
  }

  .hero {
    display: grid;
    grid-template-columns: 42px 1fr;
    gap: 10px;
    align-items: center;
  }

  .mark {
    display: grid;
    width: 42px;
    height: 42px;
    place-items: center;
    border-radius: 8px;
    background: #0f766e;
    color: white;
    font-size: 20px;
    font-weight: 800;
  }

  h1,
  h2,
  p {
    margin: 0;
  }

  h1 {
    font-size: 16px;
    line-height: 1.25;
  }

  h2 {
    margin-top: 8px;
    overflow-wrap: anywhere;
    font-size: 14px;
    line-height: 1.3;
  }

  p {
    color: color-mix(in srgb, CanvasText 70%, transparent);
    font-size: 12px;
    line-height: 1.45;
  }

  .panel,
  .add {
    padding: 12px;
    border: 1px solid color-mix(in srgb, CanvasText 14%, transparent);
    border-radius: 8px;
    background: color-mix(in srgb, CanvasText 3%, Canvas);
  }

  .status {
    display: inline-flex;
    align-items: center;
    height: 22px;
    padding: 0 8px;
    border-radius: 999px;
    background: color-mix(in srgb, CanvasText 9%, Canvas);
    color: color-mix(in srgb, CanvasText 72%, transparent);
    font-size: 11px;
    font-weight: 700;
  }

  .status.on {
    background: color-mix(in srgb, #0f766e 18%, Canvas);
    color: #0f766e;
  }

  .button,
  .icon-button {
    appearance: none;
    border: 1px solid color-mix(in srgb, CanvasText 16%, transparent);
    border-radius: 6px;
    background: color-mix(in srgb, CanvasText 6%, Canvas);
    color: CanvasText;
    font: 700 12px/1 ui-sans-serif, system-ui, sans-serif;
    cursor: pointer;
  }

  .button {
    min-height: 34px;
    padding: 0 12px;
  }

  .button.primary {
    width: 100%;
    margin-top: 12px;
    border-color: #0f766e;
    background: #0f766e;
    color: white;
  }

  .button.danger {
    width: 100%;
    margin-top: 12px;
  }

  .panel > .button:not(.primary):not(.danger) {
    width: 100%;
    margin-top: 8px;
  }

  label {
    display: block;
    margin-bottom: 8px;
    font-size: 12px;
    font-weight: 700;
  }

  .row {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 8px;
  }

  input {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    height: 34px;
    padding: 0 10px;
    border: 1px solid color-mix(in srgb, CanvasText 16%, transparent);
    border-radius: 6px;
    background: Canvas;
    color: CanvasText;
    font: 13px/1.2 ui-sans-serif, system-ui, sans-serif;
  }

  .error {
    margin-top: 8px;
    color: #b91c1c;
  }

  .preload-status {
    margin-top: 8px;
  }

  .list h2 {
    margin-top: 0;
  }

  .sites {
    display: grid;
    gap: 6px;
    margin: 10px 0 0;
    padding: 0;
    list-style: none;
  }

  .sites li {
    display: grid;
    grid-template-columns: 1fr 28px;
    gap: 8px;
    align-items: center;
    min-height: 32px;
    padding: 0 0 0 10px;
    border: 1px solid color-mix(in srgb, CanvasText 10%, transparent);
    border-radius: 6px;
    background: Canvas;
    font-size: 13px;
  }

  .sites span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .sites .empty {
    display: block;
    padding: 10px;
    color: color-mix(in srgb, CanvasText 62%, transparent);
  }

  .icon-button {
    width: 28px;
    height: 28px;
    padding: 0;
  }
`;
