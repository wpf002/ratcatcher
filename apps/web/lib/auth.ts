import type { AuthOptions } from "next-auth";
import type { OAuthConfig } from "next-auth/providers/oauth";
import { type AuthConfig, type AuthMode, groupsFrom, resolveAuthMode, type TeamGrant, teamsFor } from "./auth-config";
import { getAudit } from "./vault-instance";

const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;
export const OIDC_PROVIDER_ID = "oidc";

interface OidcProfile extends Record<string, unknown> {
  sub: string;
  email?: string;
  name?: string;
}

let mode: AuthMode | undefined;
let options: AuthOptions | undefined;

export function authMode(): AuthMode {
  mode ??= resolveAuthMode();
  return mode;
}

function oidcProvider(config: AuthConfig): OAuthConfig<OidcProfile> {
  return {
    id: OIDC_PROVIDER_ID,
    name: config.providerName,
    type: "oauth",
    wellKnown: `${config.issuer}/.well-known/openid-configuration`,
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    authorization: { params: { scope: config.scope } },
    idToken: true,
    checks: ["pkce", "state"],
    profile: (profile) => ({ id: profile.sub, email: profile.email ?? null, name: profile.name ?? profile.email ?? null }),
  };
}

function grantsFrom(config: AuthConfig, profile: unknown): TeamGrant[] {
  const claims = (profile ?? {}) as Record<string, unknown>;
  return teamsFor(groupsFrom(claims[config.groupsClaim]), config.teamMap);
}

function recordSignIn(actor: string, grants: TeamGrant[]): void {
  for (const grant of grants) {
    getAudit().record({ actor, team: grant.team, action: "auth.sign_in", target: actor, detail: { admin: grant.admin } });
  }
}

function buildOptions(config: AuthConfig): AuthOptions {
  return {
    secret: config.secret,
    providers: [oidcProvider(config)],
    session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS },
    callbacks: {
      // People whose groups map to no team get the IdP's access-denied page instead of an empty app.
      signIn: ({ profile, user }) => Boolean(user.email) && grantsFrom(config, profile).length > 0,
      // Auth.js passes the raw IdP claims only here and to signIn; profile is set only at sign-in.
      jwt: ({ token, profile }) => {
        if (profile) {
          token.teams = grantsFrom(config, profile);
          recordSignIn(token.email ?? token.sub ?? "unknown", token.teams);
        }
        return token;
      },
      session: ({ session, token }) => ({ ...session, teams: token.teams ?? [] }),
    },
  };
}

/** Auth.js settings for SSO, or null when the app runs single-user. */
export function authOptions(): AuthOptions | null {
  const current = authMode();
  if (current.kind === "local") return null;
  options ??= buildOptions(current.config);
  return options;
}
