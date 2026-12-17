import { getToken } from "next-auth/jwt";
import { type NextRequest, NextResponse } from "next/server";
import { type AuthMode, resolveAuthMode } from "./lib/auth-config";
import { contentSecurityPolicy } from "./lib/csp";
import { clientAddress, createRateLimiter } from "./lib/rate-limit";

/** Shippers authenticate with ingest tokens, and health checks carry no credentials. */
const TOKEN_OR_OPEN_PREFIXES = ["/api/ingest/", "/api/otlp/", "/api/health"];
const AUTH_PREFIX = "/api/auth/";
const SIGN_IN_PATH = "/api/auth/signin";
const AUTH_REQUESTS_PER_MINUTE = 30;

const allowAuthRequest = createRateLimiter({ limit: AUTH_REQUESTS_PER_MINUTE, windowMs: 60_000 });
let mode: AuthMode | undefined;
let policy: string | undefined;

function currentMode(): AuthMode {
  mode ??= resolveAuthMode();
  return mode;
}

function secured(response: NextResponse): NextResponse {
  if (!policy) {
    const current = currentMode();
    const formTargets = current.kind === "oidc" ? [new URL(current.config.issuer).origin] : [];
    policy = contentSecurityPolicy({ dev: process.env.NODE_ENV !== "production", formTargets });
  }
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

function unauthorized(request: NextRequest): NextResponse {
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  }
  const signIn = new URL(SIGN_IN_PATH, request.url);
  signIn.searchParams.set("callbackUrl", `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.redirect(signIn);
}

/** First gate: no session cookie, no app. Every page and route still checks the viewer itself. */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  return secured(await gate(request));
}

async function gate(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;
  if (TOKEN_OR_OPEN_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return NextResponse.next();
  if (pathname.startsWith(AUTH_PREFIX)) {
    if (!allowAuthRequest(clientAddress(request.headers))) {
      return NextResponse.json({ error: "Too many sign-in attempts. Wait a minute." }, { status: 429 });
    }
    return NextResponse.next();
  }
  const current = currentMode();
  if (current.kind === "local") return NextResponse.next();
  const token = await getToken({ req: request, secret: current.config.secret });
  return token ? NextResponse.next() : unauthorized(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|icon.svg|favicon.ico).*)"],
};
