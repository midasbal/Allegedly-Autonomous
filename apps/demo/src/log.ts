/** A structured logger: one JSON object per line. Only short scalar fields are accepted, so nothing secret can ride along by accident. */
export type LogFields = Record<string, string | number | boolean | undefined>;
export type Logger = (level: 'info' | 'warn' | 'error', msg: string, fields?: LogFields) => void;

const KEY = /^[a-zA-Z][a-zA-Z0-9]{0,23}$/;
const MAX_TEXT = 200;

export function jsonLogger(
  write: (line: string) => void = (line) => void process.stdout.write(`${line}\n`),
  now: () => number = Date.now,
): Logger {
  return (level, msg, fields = {}) => {
    const entry: Record<string, string | number | boolean> = {
      t: new Date(now()).toISOString(),
      level,
      msg: msg.slice(0, MAX_TEXT),
    };
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined || !KEY.test(key) || key in entry) continue;
      entry[key] = typeof value === 'string' ? value.slice(0, MAX_TEXT) : value;
    }
    write(JSON.stringify(entry));
  };
}

/** A logger that discards everything. */
export const silentLogger: Logger = () => undefined;
