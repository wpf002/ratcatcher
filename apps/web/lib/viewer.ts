import { type ArchiveMeta, VaultError } from "@ratcatcher/vault";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import type { TeamGrant } from "./auth-config";
import { authOptions } from "./auth";
import { getVault } from "./vault-instance";

export interface Viewer {
  email: string;
  name: string;
  teams: TeamGrant[];
}

const LOCAL_VIEWER: Viewer = { email: "local", name: "Local", teams: [{ team: "default", admin: true }] };
const SIGN_IN_PATH = "/api/auth/signin";

export class AccessError extends Error {
  readonly status: 401 | 403;
  constructor(status: 401 | 403, message: string) {
    super(message);
    this.status = status;
  }
}

/** The signed-in person, the local admin in single-user mode, or null. */
export async function getViewer(): Promise<Viewer | null> {
  const options = authOptions();
  if (!options) return LOCAL_VIEWER;
  const session = await getServerSession(options);
  const email = session?.user?.email;
  if (!email || !session.teams || session.teams.length === 0) return null;
  return { email, name: session.user?.name ?? email, teams: session.teams };
}

/** For pages: the viewer, or a redirect to sign-in. */
export async function pageViewer(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) redirect(SIGN_IN_PATH);
  return viewer;
}

/** For API routes: the viewer, or a 401 through `failure`. */
export async function apiViewer(): Promise<Viewer> {
  const viewer = await getViewer();
  if (!viewer) throw new AccessError(401, "Sign in first.");
  return viewer;
}

export function teamNames(viewer: Viewer): string[] {
  return viewer.teams.map((grant) => grant.team);
}

export function isAdmin(viewer: Viewer, team: string): boolean {
  return viewer.teams.some((grant) => grant.team === team && grant.admin);
}

export function requireAdmin(viewer: Viewer, team: string): void {
  if (!isAdmin(viewer, team)) throw new AccessError(403, `Only ${team} admins can do that.`);
}

/** Picks the team a new upload or token belongs to: the one asked for, or the viewer's first. */
export function chooseTeam(viewer: Viewer, requested: string | null | undefined): string {
  const team = requested || viewer.teams[0]?.team;
  if (!team || !teamNames(viewer).includes(team)) throw new AccessError(403, "You're not on that team.");
  return team;
}

export function visibleArchives(viewer: Viewer): ArchiveMeta[] {
  const teams = new Set(teamNames(viewer));
  return getVault()
    .list()
    .archives.filter((meta) => teams.has(meta.team));
}

/** The archive's metadata, as long as it belongs to one of the viewer's teams. Others look missing. */
export function viewerArchive(viewer: Viewer, id: string): ArchiveMeta {
  const meta = getVault().get(id);
  if (!teamNames(viewer).includes(meta.team)) throw new VaultError("not_found", "No archive with that id.");
  return meta;
}
