import path from "node:path";
import { loadVaultConfig, Spool, TokenStore, Vault } from "@ratcatcher/vault";
import { log } from "./log";

const ROLL_CHECK_MAX_MS = 15_000;
const ROLL_CHECK_FRACTION = 4;

const config = loadVaultConfig();
let vault: Vault | undefined;
let spool: Spool | undefined;
let tokens: TokenStore | undefined;
let recovered: Promise<void> | undefined;

/** One vault per server process, created on first use from validated environment settings. */
export function getVault(): Vault {
  vault ??= new Vault(config, {
    onBackgroundError: (err, context) =>
      log("error", "vault.background_failed", { ...context, error: err instanceof Error ? err.stack : String(err) }),
  });
  return vault;
}

export function getTokens(): TokenStore {
  tokens ??= new TokenStore(path.join(/*turbopackIgnore: true*/ config.dataDir, "settings"));
  return tokens;
}

function startSpool(): Spool {
  const created = new Spool(getVault(), {
    dir: path.join(/*turbopackIgnore: true*/ config.dataDir, "spool"),
    rollBytes: config.rollBytes,
    rollMs: config.rollMs,
    level: "default",
  });
  const report = (event: string) => (err: unknown) =>
    log("error", event, { error: err instanceof Error ? err.stack : String(err) });
  recovered = created.recover().then((count) => {
    if (count > 0) log("info", "spool.recovered", { files: count });
  }, report("spool.recover_failed"));
  const timer = setInterval(
    () => void created.rollAged().catch(report("spool.roll_failed")),
    Math.min(config.rollMs / ROLL_CHECK_FRACTION, ROLL_CHECK_MAX_MS),
  );
  timer.unref();
  process.once("SIGTERM", () => void created.flush().catch(report("spool.flush_failed")));
  return created;
}

/** The spool for shipped lines. Resolves after files left by an earlier process are packed. */
export async function getSpool(): Promise<Spool> {
  spool ??= startSpool();
  await recovered;
  return spool;
}
