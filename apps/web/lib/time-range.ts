const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const TIME_PRESETS = [
  { key: "any", label: "Any Time", spanMs: null },
  { key: "15m", label: "Last 15 Minutes", spanMs: 15 * MINUTE_MS },
  { key: "1h", label: "Last Hour", spanMs: HOUR_MS },
  { key: "24h", label: "Last 24 Hours", spanMs: DAY_MS },
  { key: "7d", label: "Last 7 Days", spanMs: 7 * DAY_MS },
  { key: "30d", label: "Last 30 Days", spanMs: 30 * DAY_MS },
  { key: "custom", label: "Custom Range", spanMs: null },
] as const;

export type TimePresetKey = (typeof TIME_PRESETS)[number]["key"];

export function isTimePreset(value: string): value is TimePresetKey {
  return TIME_PRESETS.some((preset) => preset.key === value);
}

/** The ISO bounds a search sends. Custom bounds pass through; presets end now. */
export function resolveRange(
  key: TimePresetKey,
  now: number,
  custom: { from: string; to: string },
): { from?: string; to?: string } {
  if (key === "custom") return { ...(custom.from ? { from: custom.from } : {}), ...(custom.to ? { to: custom.to } : {}) };
  const preset = TIME_PRESETS.find((candidate) => candidate.key === key);
  if (!preset?.spanMs) return {};
  return { from: new Date(now - preset.spanMs).toISOString(), to: new Date(now).toISOString() };
}

const pad = (value: number) => String(value).padStart(2, "0");

/** An ISO time as the value of a datetime-local input, in this machine's time zone. */
export function toLocalInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** A datetime-local value, read in this machine's time zone, as ISO. Empty stays empty. */
export function fromLocalInput(value: string): string {
  if (value === "") return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString();
}
