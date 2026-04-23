import type { Device } from '../redact.ts';

export const PRELOAD_MODEL_MESSAGE = 'redact-before-paste:preload-model';

export interface PreloadModelMessage {
  readonly type: typeof PRELOAD_MODEL_MESSAGE;
}

export interface PreloadModelResponse {
  readonly ok: boolean;
  readonly device?: Device;
  readonly error?: string;
}

export function isPreloadModelMessage(value: unknown): value is PreloadModelMessage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { type?: unknown }).type === PRELOAD_MODEL_MESSAGE
  );
}
