export type LogLevel = "error" | "warn" | "info" | "debug";

const LEVEL_PATTERN = /\b(FATAL|CRIT(?:ICAL)?|ERROR|ERR|WARN(?:ING)?|INFO|DEBUG|TRACE)\b/i;

const LEVEL_BY_TOKEN: Record<string, LogLevel> = {
  fatal: "error",
  crit: "error",
  critical: "error",
  error: "error",
  err: "error",
  warn: "warn",
  warning: "warn",
  info: "info",
  debug: "debug",
  trace: "debug",
};

/** First severity token in the line, so a message that mentions "error" after an INFO tag stays info. */
export function detectLevel(line: string): LogLevel | null {
  const match = LEVEL_PATTERN.exec(line);
  return match ? (LEVEL_BY_TOKEN[match[1].toLowerCase()] ?? null) : null;
}
