import { loadVaultConfig, Vault } from "@ratcatcher/vault";
import { log } from "./log";

let instance: Vault | undefined;

/** One vault per server process, created on first use from validated environment settings. */
export function getVault(): Vault {
  instance ??= new Vault(loadVaultConfig(), {
    onBackgroundError: (err, context) =>
      log("error", "vault.background_failed", { ...context, error: err instanceof Error ? err.stack : String(err) }),
  });
  return instance;
}
