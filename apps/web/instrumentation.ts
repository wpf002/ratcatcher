export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { authMode } = await import("./lib/auth");
  const { getSpool, getVault } = await import("./lib/vault-instance");
  authMode();
  getVault();
  // Packs lines a previous process accepted but never rolled; failures are logged inside the spool.
  void getSpool();
}
