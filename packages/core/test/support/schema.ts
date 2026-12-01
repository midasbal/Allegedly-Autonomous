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

/** Validates a receipt document against spec/receipt-v1.schema.json. Returns the error messages, empty if valid. */
export function schemaErrors(document: unknown): string[] {
  if (validate(document)) return [];
  return (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? ''}`);
}
