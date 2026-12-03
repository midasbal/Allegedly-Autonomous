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
  addSchema(schema: unknown): unknown;
  getSchema(ref: string): Validator | undefined;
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

// The evidence formats (Stage 4): the receipt log (its root is an entry, its anchors file lines are #/$defs/anchorRecord), the agent
// log, and the bundle, which refers to the other two by their ids.
const LOG_ID = 'https://allegedly-autonomous.example/spec/receipt-log-v1.schema.json';
const readSpec = (file: string): unknown => JSON.parse(readFileSync(resolve(SPEC_DIR, file), 'utf8'));
const logSchema = readSpec('receipt-log-v1.schema.json');
const agentSchema = readSpec('agent-log-v1.schema.json');
ajv.addSchema(logSchema);
ajv.addSchema(agentSchema);
const validateLogEntry = ajv.getSchema(LOG_ID)!;
const validateAnchorRecord = ajv.getSchema(`${LOG_ID}#/$defs/anchorRecord`)!;
const validateAnchorData = ajv.getSchema(`${LOG_ID}#/$defs/anchorData`)!;
const validateAgentEntry = ajv.getSchema(
  'https://allegedly-autonomous.example/spec/agent-log-v1.schema.json',
)!;
const validateBundle = ajv.compile(readSpec('bundle-v1.schema.json'));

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

/** Validates one entry of a seller's receipt log against spec/receipt-log-v1.schema.json. */
export const schemaErrorsLogEntry = (document: unknown): string[] =>
  validateLogEntry(document) ? [] : messages(validateLogEntry);
/** Validates one line of a seller's anchors file (#/$defs/anchorRecord of the receipt log schema). */
export const schemaErrorsAnchor = (document: unknown): string[] =>
  validateAnchorRecord(document) ? [] : messages(validateAnchorRecord);
/** Validates the hex of the 81 bytes an anchor transaction carries (#/$defs/anchorData). */
export const schemaErrorsAnchorData = (document: unknown): string[] =>
  validateAnchorData(document) ? [] : messages(validateAnchorData);
/** Validates one entry of a paying agent's log against spec/agent-log-v1.schema.json. */
export const schemaErrorsAgentEntry = (document: unknown): string[] =>
  validateAgentEntry(document) ? [] : messages(validateAgentEntry);
/** Validates a dispute bundle against spec/bundle-v1.schema.json. */
export const schemaErrorsBundle = (document: unknown): string[] =>
  validateBundle(document) ? [] : messages(validateBundle);

/** Validates a receipt against the schema of the version it names (v1 unless `v` is "2"). */
export function schemaErrors(document: unknown): string[] {
  const version =
    typeof document === 'object' && document !== null ? (document as { v?: unknown }).v : undefined;
  return version === '2' ? schemaErrorsV2(document) : schemaErrorsV1(document);
}
