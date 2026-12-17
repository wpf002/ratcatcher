import { searchQuerySchema, type SearchResult, searchVault } from "@ratcatcher/vault";
import type { Metadata } from "next";
import { SearchView } from "@/components/search-view";
import { getVault } from "@/lib/vault-instance";
import { pageViewer, teamNames, visibleArchives } from "@/lib/viewer";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Search" };

const firstValue = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

export default async function SearchPage(props: PageProps<"/search">) {
  const params = await props.searchParams;
  const viewer = await pageViewer();
  const archives = visibleArchives(viewer).map((meta) => ({ id: meta.id, name: meta.name }));
  const phrase = firstValue(params.q);
  const ignoreCase = firstValue(params.i) === "1";
  const archiveId = firstValue(params.a);
  const scoped = archives.some((archive) => archive.id === archiveId);
  const query = searchQuerySchema.safeParse({ phrase, ignoreCase, ...(scoped ? { archiveIds: [archiveId] } : {}) });
  const initialResult: SearchResult | null = phrase !== "" && query.success ? await searchVault(getVault(), query.data, teamNames(viewer)) : null;
  return (
    <div className="page">
      <SearchView
        archives={archives}
        initialPhrase={phrase}
        initialIgnoreCase={ignoreCase}
        initialArchiveId={scoped ? archiveId : ""}
        initialResult={initialResult}
      />
    </div>
  );
}
