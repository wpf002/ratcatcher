/** Fixed-window counter per key. In memory, so each server process limits on its own. */
export function createRateLimiter(options: { limit: number; windowMs: number }) {
  const windows = new Map<string, { start: number; count: number }>();
  return function allow(key: string, now = Date.now()): boolean {
    const current = windows.get(key);
    if (!current || now - current.start >= options.windowMs) {
      if (windows.size > MAX_TRACKED_KEYS) prune(now);
      windows.set(key, { start: now, count: 1 });
      return true;
    }
    current.count++;
    return current.count <= options.limit;
  };

  function prune(now: number): void {
    for (const [key, window] of windows) if (now - window.start >= options.windowMs) windows.delete(key);
  }
}

const MAX_TRACKED_KEYS = 10_000;

/** The client address as the first proxy saw it. */
export function clientAddress(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip") || "unknown";
}
