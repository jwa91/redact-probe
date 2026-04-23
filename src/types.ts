export const PII_CATEGORIES = [
  'private_person',
  'private_email',
  'private_phone',
  'private_address',
  'private_url',
  'private_date',
  'account_number',
  'secret',
] as const;

export type PiiCategory = (typeof PII_CATEGORIES)[number];

export interface PiiSpan {
  readonly category: PiiCategory;
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly score: number;
}

export const MASK_FOR_CATEGORY: Readonly<Record<PiiCategory, string>> = {
  private_person: '[NAME]',
  private_email: '[EMAIL]',
  private_phone: '[PHONE]',
  private_address: '[ADDRESS]',
  private_url: '[URL]',
  private_date: '[DATE]',
  account_number: '[ACCOUNT]',
  secret: '[SECRET]',
};

export function isPiiCategory(value: string): value is PiiCategory {
  return (PII_CATEGORIES as readonly string[]).includes(value);
}
