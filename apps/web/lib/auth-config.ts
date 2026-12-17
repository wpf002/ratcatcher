import { withoutBlankValues } from "@ratcatcher/vault";
import { z } from "zod";

export interface TeamGrant {
  team: string;
  admin: boolean;
}

/** `group=team` or `group=team:admin`; `*` as the group matches every signed-in person. */
const GRANT_PATTERN = /^([^=,\s]+)=([a-z0-9][a-z0-9_-]{0,62})(:admin)?$/;
const WILDCARD_GROUP = "*";

/** Parses AUTH_TEAM_MAP, for example `eng-payments=payments,sre=platform:admin,*=default`. */
export function parseTeamMap(text: string): Map<string, TeamGrant[]> {
  const map = new Map<string, TeamGrant[]>();
  for (const entry of text.split(",").map((part) => part.trim()).filter(Boolean)) {
    const match = GRANT_PATTERN.exec(entry);
    if (!match) throw new Error(`AUTH_TEAM_MAP entry "${entry}" should look like group=team or group=team:admin`);
    map.set(match[1], [...(map.get(match[1]) ?? []), { team: match[2], admin: match[3] !== undefined }]);
  }
  return map;
}

/** The teams a person's IdP groups grant. Admin on any matching entry makes them admin of that team. */
export function teamsFor(groups: readonly string[], map: Map<string, TeamGrant[]>): TeamGrant[] {
  const byTeam = new Map<string, boolean>();
  for (const group of [...groups, WILDCARD_GROUP]) {
    for (const grant of map.get(group) ?? []) byTeam.set(grant.team, (byTeam.get(grant.team) ?? false) || grant.admin);
  }
  return [...byTeam].map(([team, admin]) => ({ team, admin })).sort((a, b) => a.team.localeCompare(b.team));
}

/** Reads a groups claim that IdPs send as an array, a single string, or not at all. */
export function groupsFrom(claim: unknown): string[] {
  if (Array.isArray(claim)) return claim.filter((value): value is string => typeof value === "string");
  return typeof claim === "string" ? [claim] : [];
}

const MIN_SECRET_LENGTH = 32;

const authEnvSchema = z.object({
  AUTH_OIDC_ISSUER: z.url({ protocol: /^https?$/ }),
  AUTH_OIDC_CLIENT_ID: z.string().min(1),
  AUTH_OIDC_CLIENT_SECRET: z.string().min(1),
  AUTH_OIDC_NAME: z.string().min(1).max(40).default("SSO"),
  AUTH_OIDC_SCOPE: z.string().regex(/^openid( [\w:.-]+)*$/, "AUTH_OIDC_SCOPE must start with openid").default("openid email profile"),
  AUTH_GROUPS_CLAIM: z.string().min(1).default("groups"),
  AUTH_TEAM_MAP: z.string().min(1),
  NEXTAUTH_SECRET: z.string().min(MIN_SECRET_LENGTH, `NEXTAUTH_SECRET must be at least ${MIN_SECRET_LENGTH} characters`),
  NEXTAUTH_URL: z.url({ protocol: /^https?$/ }),
});

export interface AuthConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  providerName: string;
  scope: string;
  groupsClaim: string;
  teamMap: Map<string, TeamGrant[]>;
  secret: string;
}

/** Validates sign-in settings and throws with every problem listed, so a bad deploy fails at once. */
export function loadAuthConfig(env: Record<string, string | undefined> = process.env): AuthConfig {
  const parsed = authEnvSchema.safeParse(withoutBlankValues(env));
  if (!parsed.success) throw new Error(`Invalid sign-in configuration: ${z.prettifyError(parsed.error)}`);
  return {
    issuer: parsed.data.AUTH_OIDC_ISSUER.replace(/\/$/, ""),
    clientId: parsed.data.AUTH_OIDC_CLIENT_ID,
    clientSecret: parsed.data.AUTH_OIDC_CLIENT_SECRET,
    providerName: parsed.data.AUTH_OIDC_NAME,
    scope: parsed.data.AUTH_OIDC_SCOPE,
    groupsClaim: parsed.data.AUTH_GROUPS_CLAIM,
    teamMap: parseTeamMap(parsed.data.AUTH_TEAM_MAP),
    secret: parsed.data.NEXTAUTH_SECRET,
  };
}

export type AuthMode = { kind: "oidc"; config: AuthConfig } | { kind: "local" };

/**
 * SSO when an issuer is set. Without one, development runs as a single local admin; production refuses
 * to start unless RAT_AUTH=none says the open, single-user mode is intended.
 */
export function resolveAuthMode(rawEnv: Record<string, string | undefined> = process.env): AuthMode {
  const env = withoutBlankValues(rawEnv);
  if (env.AUTH_OIDC_ISSUER) return { kind: "oidc", config: loadAuthConfig(env) };
  if (env.RAT_AUTH === "none" || env.NODE_ENV !== "production") return { kind: "local" };
  throw new Error("Set AUTH_OIDC_ISSUER and the other AUTH_ settings, or RAT_AUTH=none for a single-user install.");
}
