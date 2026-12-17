/**
 * The page's Content-Security-Policy. `formTargets` are extra origins a form may post or redirect to;
 * the sign-in form redirects to the identity provider, and browsers check form-action on redirects.
 */
export function contentSecurityPolicy(options: { dev: boolean; formTargets: readonly string[] }): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${options.dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self'${options.dev ? " ws:" : ""}`,
    "frame-ancestors 'none'",
    "base-uri 'self'",
    ["form-action 'self'", ...options.formTargets].join(" "),
    "object-src 'none'",
  ].join("; ");
}
