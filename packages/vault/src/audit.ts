import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const AUDIT_ACTIONS = [
  "auth.sign_in",
  "token.create",
  "token.revoke",
  "archive.upload",
  "archive.delete",
  "archive.download",
  "retention.update",
  "retention.expire",
] as const;

const auditEntrySchema = z.strictObject({
  at: z.iso.datetime(),
  /** An email for people, "system" for retention sweeps. */
  actor: z.string().min(1).max(320),
  team: z.string().max(63),
  action: z.enum(AUDIT_ACTIONS),
  target: z.string().max(200),
  detail: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
});

export type AuditEntry = z.infer<typeof auditEntrySchema>;
export type AuditInput = Omit<AuditEntry, "at" | "detail"> & { detail?: AuditEntry["detail"] };

const DEFAULT_READ_LIMIT = 200;

/** Append-only record of sign-ins, token changes, exports and deletes. One JSON object per line. */
export class AuditLog {
  private readonly file: string;

  constructor(settingsDir: string) {
    fs.mkdirSync(settingsDir, { recursive: true });
    this.file = path.join(settingsDir, "audit.jsonl");
  }

  record(input: AuditInput): AuditEntry {
    const entry = auditEntrySchema.parse({ ...input, at: new Date().toISOString() });
    fs.appendFileSync(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    return entry;
  }

  /** Newest first, limited to `teams`. Lines that don't parse are skipped, not fatal. */
  read(teams: readonly string[], limit = DEFAULT_READ_LIMIT): AuditEntry[] {
    if (!fs.existsSync(this.file)) return [];
    const entries: AuditEntry[] = [];
    const lines = fs.readFileSync(this.file, "utf8").split("\n");
    for (let i = lines.length - 1; i >= 0 && entries.length < limit; i--) {
      if (lines[i] === "") continue;
      const parsed = auditEntrySchema.safeParse(safeJson(lines[i]));
      if (parsed.success && teams.includes(parsed.data.team)) entries.push(parsed.data);
    }
    return entries;
  }
}

function safeJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}
