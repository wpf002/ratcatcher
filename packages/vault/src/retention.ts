import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { AuditLog } from "./audit.ts";
import { type ArchiveMeta, slugSchema } from "./meta.ts";
import type { Vault } from "./vault.ts";

const MS_PER_DAY = 86_400_000;
/** Ten years; compliance retention rarely asks for more and a typo shouldn't mean forever. */
export const MAX_RETENTION_DAYS = 3650;

const daysSchema = z.number().int().positive().max(MAX_RETENTION_DAYS);
export const teamRetentionSchema = z.strictObject({
  /** Days to keep archives of streams without their own rule. Null keeps them forever. */
  defaultDays: daysSchema.nullable(),
  streams: z.record(slugSchema, daysSchema).default({}),
});
const retentionFileSchema = z.record(slugSchema, teamRetentionSchema);

export type TeamRetention = z.infer<typeof teamRetentionSchema>;

const KEEP_FOREVER: TeamRetention = { defaultDays: null, streams: {} };

/** How long each team keeps each stream. */
export class RetentionStore {
  private readonly file: string;

  constructor(settingsDir: string) {
    fs.mkdirSync(settingsDir, { recursive: true });
    this.file = path.join(settingsDir, "retention.json");
  }

  private read(): Record<string, TeamRetention> {
    if (!fs.existsSync(this.file)) return {};
    return retentionFileSchema.parse(JSON.parse(fs.readFileSync(this.file, "utf8")));
  }

  get(team: string): TeamRetention {
    return this.read()[team] ?? KEEP_FOREVER;
  }

  set(team: string, rule: TeamRetention): void {
    const all = { ...this.read(), [team]: teamRetentionSchema.parse(rule) };
    const partialFile = `${this.file}.${randomUUID()}`;
    fs.writeFileSync(partialFile, JSON.stringify(all, null, 2), { flag: "wx" });
    fs.renameSync(partialFile, this.file);
  }
}

/** Days this archive is kept, or null for forever. */
export function retentionDays(rule: TeamRetention, stream: string): number | null {
  return rule.streams[stream] ?? rule.defaultDays;
}

/** An archive expires once its newest line (or, without line times, its upload) is older than the rule. */
export function isExpired(meta: ArchiveMeta, days: number | null, now: number): boolean {
  if (days === null) return false;
  const newest = Date.parse(meta.lastAt ?? meta.createdAt);
  return now - newest > days * MS_PER_DAY;
}

/** Deletes every expired archive, locally and in the bucket, and records each delete. */
export async function sweepRetention(vault: Vault, rules: RetentionStore, audit: AuditLog, now = Date.now()): Promise<string[]> {
  const removed: string[] = [];
  for (const meta of vault.list().archives) {
    const days = retentionDays(rules.get(meta.team), meta.stream);
    if (!isExpired(meta, days, now) || vault.isMeasuring(meta.id)) continue;
    await vault.remove(meta.id);
    audit.record({
      actor: "system",
      team: meta.team,
      action: "retention.expire",
      target: meta.id,
      detail: { name: meta.name, stream: meta.stream, days, lastAt: meta.lastAt },
    });
    removed.push(meta.id);
  }
  return removed;
}
