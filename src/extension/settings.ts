export interface ExtensionSettings {
  readonly allowedHosts: readonly string[];
}

export const SETTINGS_KEY = 'redactBeforePasteSettings';

const DEFAULT_SETTINGS: ExtensionSettings = {
  allowedHosts: [],
};

export async function readSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return parseSettings(stored[SETTINGS_KEY]);
}

export async function writeSettings(settings: ExtensionSettings): Promise<void> {
  await chrome.storage.local.set({
    [SETTINGS_KEY]: normalizeSettings(settings),
  });
}

export async function addAllowedHost(input: string): Promise<ExtensionSettings> {
  const host = normalizeHostInput(input);
  if (!host) throw new Error('Enter a valid website, for example chatgpt.com.');

  const settings = await readSettings();
  const allowedHosts = sortHosts(uniqueHosts([...settings.allowedHosts, host]));
  const next = { allowedHosts };
  await writeSettings(next);
  return next;
}

export async function removeAllowedHost(host: string): Promise<ExtensionSettings> {
  const normalized = normalizeHostInput(host);
  if (!normalized) return readSettings();

  const settings = await readSettings();
  const next = {
    allowedHosts: settings.allowedHosts.filter((allowedHost) => allowedHost !== normalized),
  };
  await writeSettings(next);
  return next;
}

export function parseSettings(value: unknown): ExtensionSettings {
  if (!value || typeof value !== 'object') return DEFAULT_SETTINGS;

  const rawHosts = (value as { allowedHosts?: unknown }).allowedHosts;
  if (!Array.isArray(rawHosts)) return DEFAULT_SETTINGS;

  return normalizeSettings({
    allowedHosts: rawHosts.filter((host): host is string => typeof host === 'string'),
  });
}

export function normalizeSettings(settings: ExtensionSettings): ExtensionSettings {
  return {
    allowedHosts: sortHosts(
      uniqueHosts(settings.allowedHosts.map(normalizeHostInput).filter(isString)),
    ),
  };
}

export function normalizeHostInput(input: string): string | null {
  const trimmed = input.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
  if (!trimmed) return null;

  const value = /^[a-z][a-z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;

  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return normalizeHostname(url.hostname);
  } catch {
    return null;
  }
}

export function hostMatchesAllowed(currentHost: string, allowedHost: string): boolean {
  return currentHost === allowedHost || currentHost.endsWith(`.${allowedHost}`);
}

export function isHostAllowed(currentHost: string, settings: ExtensionSettings): boolean {
  const normalized = normalizeHostInput(currentHost);
  if (!normalized) return false;
  return settings.allowedHosts.some((allowedHost) => hostMatchesAllowed(normalized, allowedHost));
}

function normalizeHostname(hostname: string): string | null {
  const normalized = hostname.trim().toLowerCase().replace(/^\*\./, '').replace(/\.$/, '');
  if (!normalized || normalized.includes('..')) return null;
  if (!/^[a-z0-9.-]+$/.test(normalized)) return null;
  if (!normalized.includes('.') && normalized !== 'localhost') return null;
  return normalized;
}

function uniqueHosts(hosts: readonly string[]): string[] {
  return [...new Set(hosts)];
}

function sortHosts(hosts: readonly string[]): string[] {
  return [...hosts].sort((a, b) => a.localeCompare(b));
}

function isString(value: string | null): value is string {
  return typeof value === 'string';
}
