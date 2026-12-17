export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getVault } = await import("./lib/vault-instance");
  getVault();
}
