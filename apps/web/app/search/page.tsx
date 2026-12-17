import { searchQuerySchema, type SearchResult, searchVault } from "@ratcatcher/vault";
import type { Metadata } from "next";
import { type SearchState, SearchView } from "@/components/search-view";
import { scopeFilter } from "@/lib/search-scope";
import { isTimePreset, resolveRange, toLocalInput } from "@/lib/time-range";
import { getVault } from "@/lib/vault-instance";
import { pageViewer, teamNames, type Viewer, visibleArchives } from "@/lib/viewer";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Search" };

const firstValue = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

function scopeFrom(params: Record<string, string | string[] | undefined>, archiveIds: string[], streams: string[]): string {
  const archiveId = firstValue(params.a);
  if (archiveIds.includes(archiveId)) return `a:${archiveId}`;
  const stream = firstValue(params.s);
  return streams.includes(stream) ? `s:${stream}` : "";
}

/** Runs the search the URL describes, so a shared or reloaded link shows results at once. */
async function searchFromUrl(viewer: Viewer, state: SearchState, custom: { from: string; to: string }): Promise<SearchResult | null> {
  if (state.phrase === "") return null;
  const range = resolveRange(state.timeKey, Date.now(), custom);
  const query = searchQuerySchema.safeParse({ phrase: state.phrase, ignoreCase: state.ignoreCase, ...scopeFilter(state.scope), ...range });
  return query.success ? searchVault(getVault(), query.data, teamNames(viewer)) : null;
}

export default async function SearchPage(props: PageProps<"/search">) {
  const params = await props.searchParams;
  const viewer = await pageViewer();
  const archives = visibleArchives(viewer).map((meta) => ({ id: meta.id, name: meta.name, stream: meta.stream }));
  const streams = [...new Set(archives.map((archive) => archive.stream))].sort();
  const time = firstValue(params.t);
  const initial: SearchState = {
    phrase: firstValue(params.q),
    ignoreCase: firstValue(params.i) === "1",
    scope: scopeFrom(params, archives.map((archive) => archive.id), streams),
    timeKey: isTimePreset(time) ? time : "any",
    fromLocal: toLocalInput(firstValue(params.from)),
    toLocal: toLocalInput(firstValue(params.to)),
  };
  const initialResult = await searchFromUrl(viewer, initial, { from: firstValue(params.from), to: firstValue(params.to) });
  return (
    <div className="page">
      <SearchView archives={archives} streams={streams} initial={initial} initialResult={initialResult} />
    </div>
  );
}
