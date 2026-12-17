import { performance } from "node:perf_hooks";
import { toText } from "@ratcatcher/engine";
import { z } from "zod";
import { type FieldFilter, keepLine, type LineFilter, parseSearchText } from "./line-filter.ts";
import { type ArchiveMeta, isArchiveId, slugSchema } from "./meta.ts";
import type { Vault } from "./vault.ts";

export const MAX_PHRASE_LENGTH = 1024;
export const DEFAULT_HIT_LIMIT = 500;
export const MAX_HIT_LIMIT = 5000;

export const searchQuerySchema = z.strictObject({
  phrase: z
    .string()
    .min(1, "Type a phrase to search for.")
    .max(MAX_PHRASE_LENGTH, `Keep the phrase under ${MAX_PHRASE_LENGTH} characters.`)
    .refine((value) => !/[\r\n]/.test(value), "A phrase can't span lines.")
    .refine((value) => {
      const parsed = parseSearchText(value);
      return parsed.phrase !== "" || parsed.fields.length > 0;
    }, "Type a phrase or a field=value filter."),
  ignoreCase: z.boolean().default(false),
  archiveIds: z.array(z.string().refine(isArchiveId, "Unknown archive id.")).max(500).optional(),
  streams: z.array(slugSchema).max(100).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  limit: z.number().int().positive().max(MAX_HIT_LIMIT).default(DEFAULT_HIT_LIMIT),
}).refine((query) => !query.from || !query.to || Date.parse(query.from) <= Date.parse(query.to), {
  message: "The start of the time range must come before its end.",
  path: ["to"],
});

export type SearchQuery = z.infer<typeof searchQuerySchema>;

export interface SearchHit {
  archiveId: string;
  archiveName: string;
  line: number;
  text: string;
}

export interface ArchiveSearchStats {
  archiveId: string;
  archiveName: string;
  matches: number;
  openedBytes: number;
  rawBytes: number;
}

export interface SearchResult {
  /** The text part of the search, without field filters; what gets highlighted. */
  phrase: string;
  fields: FieldFilter[];
  ignoreCase: boolean;
  hits: SearchHit[];
  perArchive: ArchiveSearchStats[];
  openedBytes: number;
  rawBytes: number;
  truncated: boolean;
  ms: number;
}

function overlaps(meta: ArchiveMeta, fromMs: number | null, toMs: number | null): boolean {
  if (meta.firstAt === null || meta.lastAt === null) return true;
  return (fromMs === null || Date.parse(meta.lastAt) >= fromMs) && (toMs === null || Date.parse(meta.firstAt) <= toMs);
}

function searchTargets(vault: Vault, query: SearchQuery, teams: readonly string[] | null, filter: LineFilter): ArchiveMeta[] {
  const wanted = query.archiveIds ? new Set(query.archiveIds) : null;
  const streams = query.streams ? new Set(query.streams) : null;
  return vault
    .list()
    .archives.filter(
      (meta) =>
        (teams === null || teams.includes(meta.team)) &&
        (wanted === null || wanted.has(meta.id)) &&
        (streams === null || streams.has(meta.stream)) &&
        overlaps(meta, filter.fromMs, filter.toMs),
    );
}

/**
 * Searches archives newest first and stops once `limit` lines have been collected. `teams` limits
 * the search to archives those teams own; null searches every archive.
 */
export async function searchVault(
  vault: Vault,
  query: SearchQuery,
  teams: readonly string[] | null = null,
): Promise<SearchResult> {
  const started = performance.now();
  const { phrase, fields } = parseSearchText(query.phrase);
  const filter: LineFilter = {
    fromMs: query.from ? Date.parse(query.from) : null,
    toMs: query.to ? Date.parse(query.to) : null,
    fields,
    ignoreCase: query.ignoreCase,
  };
  const filtered = fields.length > 0 || filter.fromMs !== null || filter.toMs !== null;
  // With only field filters, the longest value narrows the lines the engine rebuilds.
  const enginePhrase = phrase !== "" ? phrase : fields.map((f) => f.value).sort((a, b) => b.length - a.length)[0] ?? "";
  const hits: SearchHit[] = [];
  const perArchive: ArchiveSearchStats[] = [];

  for (const target of enginePhrase === "" ? [] : searchTargets(vault, query, teams, filter)) {
    if (hits.length >= query.limit) break;
    await vault.withArchive(target.id, (archive, meta) => {
      const stats: ArchiveSearchStats = {
        archiveId: meta.id,
        archiveName: meta.name,
        matches: 0,
        openedBytes: 0,
        rawBytes: meta.rawBytes,
      };
      const finds = archive.find(enginePhrase, {
        ignoreCase: query.ignoreCase,
        withText: true,
        limit: query.limit - hits.length,
        ...(filtered ? { keep: (latin1: string) => keepLine(toText(latin1), filter) } : {}),
      });
      for (const block of finds) {
        stats.matches += block.count;
        stats.openedBytes += block.opened;
        for (const match of block.matches) {
          hits.push({ archiveId: meta.id, archiveName: meta.name, line: match.line, text: toText(match.latin1) });
        }
      }
      perArchive.push(stats);
    });
  }

  const sum = (pick: (s: ArchiveSearchStats) => number) => perArchive.reduce((total, s) => total + pick(s), 0);
  return {
    phrase,
    fields,
    ignoreCase: query.ignoreCase,
    hits,
    perArchive,
    openedBytes: sum((s) => s.openedBytes),
    rawBytes: sum((s) => s.rawBytes),
    truncated: hits.length >= query.limit,
    ms: performance.now() - started,
  };
}
