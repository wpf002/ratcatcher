import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { slugSchema } from "./meta.ts";

const TOKEN_PREFIX = "rat_";
const SECRET_BYTES = 32;
const ID_LENGTH = 12;
const TOKEN_SHAPE = /^rat_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;

const tokenRecordSchema = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{12}$/),
  team: slugSchema,
  name: z.string().min(1).max(80),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.iso.datetime(),
  createdBy: z.string().max(320),
});
const tokenFileSchema = z.array(tokenRecordSchema);

export type IngestToken = z.infer<typeof tokenRecordSchema>;
/** What the settings page may show: never the hash. */
export type IngestTokenSummary = Omit<IngestToken, "sha256">;

const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");
const summary = ({ sha256: _hash, ...rest }: IngestToken): IngestTokenSummary => rest;

/**
 * Ingest tokens, one file per vault. Only a SHA-256 of each secret is stored; the secret is 256
 * random bits, so a fast hash is enough and lookups stay cheap on every ingest request.
 */
export class TokenStore {
  private readonly file: string;

  constructor(settingsDir: string) {
    fs.mkdirSync(settingsDir, { recursive: true });
    this.file = path.join(settingsDir, "tokens.json");
  }

  private read(): IngestToken[] {
    if (!fs.existsSync(this.file)) return [];
    return tokenFileSchema.parse(JSON.parse(fs.readFileSync(this.file, "utf8")));
  }

  private write(tokens: IngestToken[]): void {
    const partialFile = `${this.file}.${randomUUID()}`;
    fs.writeFileSync(partialFile, JSON.stringify(tokenFileSchema.parse(tokens), null, 2), { flag: "wx", mode: 0o600 });
    fs.renameSync(partialFile, this.file);
  }

  /** Returns the secret token once. It can't be read back later. */
  create(input: { team: string; name: string; createdBy: string }): { token: string; record: IngestTokenSummary } {
    const id = randomBytes(ID_LENGTH / 2).toString("hex");
    const secret = randomBytes(SECRET_BYTES).toString("base64url");
    const record = tokenRecordSchema.parse({
      id,
      team: input.team,
      name: input.name,
      sha256: hashSecret(secret),
      createdAt: new Date().toISOString(),
      createdBy: input.createdBy,
    });
    this.write([...this.read(), record]);
    return { token: `${TOKEN_PREFIX}${id}_${secret}`, record: summary(record) };
  }

  /** The token's record when the secret matches, null for anything else. */
  verify(token: string): IngestTokenSummary | null {
    const match = TOKEN_SHAPE.exec(token);
    if (!match) return null;
    const record = this.read().find((t) => t.id === match[1]);
    if (!record) return null;
    const given = Buffer.from(hashSecret(match[2]), "hex");
    return timingSafeEqual(given, Buffer.from(record.sha256, "hex")) ? summary(record) : null;
  }

  list(teams: readonly string[]): IngestTokenSummary[] {
    return this.read()
      .filter((t) => teams.includes(t.team))
      .map(summary);
  }

  /** Removes a token if it belongs to one of `teams`. Returns the removed record, or null. */
  revoke(id: string, teams: readonly string[]): IngestTokenSummary | null {
    const tokens = this.read();
    const found = tokens.find((t) => t.id === id && teams.includes(t.team));
    if (!found) return null;
    this.write(tokens.filter((t) => t !== found));
    return summary(found);
  }
}
