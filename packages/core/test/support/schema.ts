import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import AjvModule from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';

interface Validator {
  (data: unknown): boolean;
  errors?: { instancePath: string; message?: string }[] | null;
}
interface AjvInstance {
  compile(schema: unknown): Validator;
}

// ajv and ajv-formats are CommonJS packages: unwrap the default export under NodeNext.
const unwrap = <T>(module: unknown): T => ((module as { default?: unknown }).default ?? module) as T;
const Ajv2020 = unwrap<new (options: object) => AjvInstance>(AjvModule);
const addFormats = unwrap<(ajv: AjvInstance) => void>(addFormatsModule);

const here = dirname(fileURLToPath(import.meta.url));
export const SPEC_DIR = resolve(here, '../../../../spec');

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validate = ajv.compile(JSON.parse(readFileSync(resolve(SPEC_DIR, 'receipt-v1.schema.json'), 'utf8')));
const validateV2 = ajv.compile(JSON.parse(readFileSync(resolve(SPEC_DIR, 'receipt-v2.schema.json'), 'utf8')));

const messages = (check: Validator): string[] =>
  (check.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`);

/** Validates a receipt document against spec/receipt-v1.schema.json. Returns the error messages, empty if valid. */
export function schemaErrorsV1(document: unknown): string[] {
  return validate(document) ? [] : messages(validate);
}

/** Validates a receipt document against spec/receipt-v2.schema.json. Returns the error messages, empty if valid. */
export function schemaErrorsV2(document: unknown): string[] {
  return validateV2(document) ? [] : messages(validateV2);
}

/** Validates a receipt against the schema of the version it names (v1 unless `v` is "2"). */
export function schemaErrors(document: unknown): string[] {
  const version =
    typeof document === 'object' && document !== null ? (document as { v?: unknown }).v : undefined;
  return version === '2' ? schemaErrorsV2(document) : schemaErrorsV1(document);
}
