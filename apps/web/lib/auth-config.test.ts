import assert from "node:assert/strict";
import { test } from "node:test";
import { groupsFrom, loadAuthConfig, parseTeamMap, resolveAuthMode, teamsFor } from "./auth-config.ts";

test("IdP groups map to teams, admin wins, and * applies to everyone", () => {
  const map = parseTeamMap("eng-payments=payments, sre=platform:admin, sre=payments:admin, *=default");
  assert.deepEqual(teamsFor(["eng-payments"], map), [
    { team: "default", admin: false },
    { team: "payments", admin: false },
  ]);
  assert.deepEqual(teamsFor(["sre", "eng-payments"], map), [
    { team: "default", admin: false },
    { team: "payments", admin: true },
    { team: "platform", admin: true },
  ]);
  assert.deepEqual(teamsFor([], parseTeamMap("eng=payments")), []);
});

test("bad team map entries and missing settings fail loudly", () => {
  assert.throws(() => parseTeamMap("eng=Payments"), /AUTH_TEAM_MAP/);
  assert.throws(() => parseTeamMap("eng"), /AUTH_TEAM_MAP/);
  assert.throws(() => loadAuthConfig({}), /AUTH_OIDC_ISSUER/);
  assert.throws(
    () =>
      loadAuthConfig({
        AUTH_OIDC_ISSUER: "https://idp.example.com",
        AUTH_OIDC_CLIENT_ID: "x",
        AUTH_OIDC_CLIENT_SECRET: "y",
        AUTH_TEAM_MAP: "*=default",
        NEXTAUTH_SECRET: "short",
        NEXTAUTH_URL: "http://localhost:4100",
      }),
    /NEXTAUTH_SECRET/,
  );
});

test("groups claims arrive as arrays, strings or nothing", () => {
  assert.deepEqual(groupsFrom(["a", 1, "b"]), ["a", "b"]);
  assert.deepEqual(groupsFrom("a"), ["a"]);
  assert.deepEqual(groupsFrom(undefined), []);
});

test("production needs SSO or an explicit single-user opt-in", () => {
  assert.deepEqual(resolveAuthMode({ NODE_ENV: "development" }), { kind: "local" });
  assert.deepEqual(resolveAuthMode({ NODE_ENV: "production", RAT_AUTH: "none" }), { kind: "local" });
  assert.deepEqual(resolveAuthMode({ NODE_ENV: "development", AUTH_OIDC_ISSUER: "", AUTH_OIDC_NAME: "" }), { kind: "local" });
  assert.throws(() => resolveAuthMode({ NODE_ENV: "production" }), /AUTH_OIDC_ISSUER/);
});
