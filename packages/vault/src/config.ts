import path from "node:path";
import { z } from "zod";

const DEFAULT_MAX_UPLOAD_MB = 2048;
const DEFAULT_ROLL_MB = 64;
const DEFAULT_ROLL_SECONDS = 300;
const MS_PER_SECOND = 1000;
const BYTES_PER_MB = 1024 * 1024;

const envSchema = z.object({
  RAT_DATA_DIR: z.string().min(1).optional(),
  RAT_MAX_UPLOAD_MB: z.coerce.number().int().positive().default(DEFAULT_MAX_UPLOAD_MB),
  RAT_ROLL_MB: z.coerce.number().int().positive().max(1024).default(DEFAULT_ROLL_MB),
  RAT_ROLL_SECONDS: z.coerce.number().int().positive().default(DEFAULT_ROLL_SECONDS),
});

export interface VaultConfig {
  dataDir: string;
  maxUploadBytes: number;
  /** Shipped lines are packed once a stream's spool file reaches this size or age. */
  rollBytes: number;
  rollMs: number;
}

/** Reads the vault settings from the environment and throws with every problem listed if any is wrong. */
export function loadVaultConfig(env: Record<string, string | undefined> = process.env): VaultConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid vault configuration: ${z.prettifyError(parsed.error)}`);
  }
  return {
    // The data folder is chosen at run time, so bundlers must not try to trace it.
    dataDir: path.resolve(/*turbopackIgnore: true*/ parsed.data.RAT_DATA_DIR ?? "data"),
    maxUploadBytes: parsed.data.RAT_MAX_UPLOAD_MB * BYTES_PER_MB,
    rollBytes: parsed.data.RAT_ROLL_MB * BYTES_PER_MB,
    rollMs: parsed.data.RAT_ROLL_SECONDS * MS_PER_SECOND,
  };
}
