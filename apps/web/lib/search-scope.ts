/** A search scope string, `a:<archive id>`, `s:<stream>` or empty, as the API's filter fields. */
export function scopeFilter(scope: string): { archiveIds?: string[]; streams?: string[] } {
  if (scope.startsWith("a:")) return { archiveIds: [scope.slice(2)] };
  if (scope.startsWith("s:")) return { streams: [scope.slice(2)] };
  return {};
}
