import { performance } from "node:perf_hooks";
import { toText } from "@ratcatcher/engine";
import { z } from "zod";
import { isArchiveId } from "./meta.ts";
import type { Vault } from "./vault.ts";

export const MAX_PHRASE_LENGTH = 1024;
export const DEFAULT_HIT_LIMIT = 500;
export const MAX_HIT_LIMIT = 5000;

export const searchQuerySchema = z.strictObject({
  phrase: z
    .string()
    .min(1, "Type a phrase to search for.")
    .max(MAX_PHRASE_LENGTH, `Keep the phrase under ${MAX_PHRASE_LENGTH} characters.`)
    .refine((value) => !/[\r\n]/.test(value), "A phrase can't span lines."),
  ignoreCase: z.boolean().default(false),
  archiveIds: z.array(z.string().refine(isArchiveId, "Unknown archive id.")).max(500).optional(),
  limit: z.number().int().positive().max(MAX_HIT_LIMIT).default(DEFAULT_HIT_LIMIT),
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
  phrase: string;
  ignoreCase: boolean;
  hits: SearchHit[];
  perArchive: ArchiveSearchStats[];
  openedBytes: number;
  rawBytes: number;
  truncated: boolean;
  ms: number;
}

/** Searches archives newest first and stops once `limit` lines have been collected. */
export function searchVault(vault: Vault, query: SearchQuery): SearchResult {
  const started = performance.now();
  const wanted = query.archiveIds ? new Set(query.archiveIds) : null;
  const targets = vault.list().archives.filter((meta) => wanted === null || wanted.has(meta.id));
  const hits: SearchHit[] = [];
  const perArchive: ArchiveSearchStats[] = [];

  for (const target of targets) {
    if (hits.length >= query.limit) break;
    vault.withArchive(target.id, (archive, meta) => {
      const stats: ArchiveSearchStats = {
        archiveId: meta.id,
        archiveName: meta.name,
        matches: 0,
        openedBytes: 0,
        rawBytes: meta.rawBytes,
      };
      const finds = archive.find(query.phrase, {
        ignoreCase: query.ignoreCase,
        withText: true,
        limit: query.limit - hits.length,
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
    phrase: query.phrase,
    ignoreCase: query.ignoreCase,
    hits,
    perArchive,
    openedBytes: sum((s) => s.openedBytes),
    rawBytes: sum((s) => s.rawBytes),
    truncated: hits.length >= query.limit,
    ms: performance.now() - started,
  };
}
