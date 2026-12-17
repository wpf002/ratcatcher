import { randomBytes } from "node:crypto";
import Provider from "oidc-provider";
import { z } from "zod";

/*
 * A throwaway OpenID provider for trying sign-in locally. Any username signs in; names starting with
 * "admin" get the `sre` group and everyone else gets `eng`. Never point a real deployment at it.
 */
const env = z
  .object({
    DEV_OIDC_PORT: z.coerce.number().int().positive().default(4200),
    DEV_OIDC_CLIENT_ID: z.string().min(1).default("ratcatcher-dev"),
    DEV_OIDC_CLIENT_SECRET: z.string().min(16, "Set DEV_OIDC_CLIENT_SECRET to the AUTH_OIDC_CLIENT_SECRET you gave the app"),
    NEXTAUTH_URL: z.url().default("http://localhost:4100"),
  })
  .parse(process.env);

const groupsFor = (login: string) => (login.startsWith("admin") ? ["sre"] : ["eng"]);

const provider = new Provider(`http://localhost:${env.DEV_OIDC_PORT}`, {
  clients: [
    {
      client_id: env.DEV_OIDC_CLIENT_ID,
      client_secret: env.DEV_OIDC_CLIENT_SECRET,
      redirect_uris: [`${env.NEXTAUTH_URL}/api/auth/callback/oidc`],
      post_logout_redirect_uris: [env.NEXTAUTH_URL],
    },
  ],
  scopes: ["openid", "email", "profile", "groups"],
  claims: { openid: ["sub"], email: ["email", "email_verified"], profile: ["name"], groups: ["groups"] },
  conformIdTokenClaims: false,
  cookies: { keys: [randomBytes(32).toString("hex")] },
  findAccount: (_ctx, id) => ({
    accountId: id,
    claims: () => ({ sub: id, email: `${id}@example.test`, email_verified: true, name: id, groups: groupsFor(id) }),
  }),
});

provider.listen(env.DEV_OIDC_PORT, "127.0.0.1", () => {
  process.stdout.write(`Dev OIDC issuer on http://localhost:${env.DEV_OIDC_PORT}\n`);
});
