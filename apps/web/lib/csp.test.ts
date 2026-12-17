import assert from "node:assert/strict";
import { test } from "node:test";
import { contentSecurityPolicy } from "./csp.ts";

test("forms may reach the identity provider and nothing else off-site", () => {
  const policy = contentSecurityPolicy({ dev: false, formTargets: ["https://idp.example.com"] });
  assert.match(policy, /form-action 'self' https:\/\/idp\.example\.com;/);
  assert.doesNotMatch(policy, /unsafe-eval/);
  assert.match(contentSecurityPolicy({ dev: true, formTargets: [] }), /script-src 'self' 'unsafe-inline' 'unsafe-eval'/);
});
