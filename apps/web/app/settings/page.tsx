import type { Metadata } from "next";
import { RetentionPanel, type TeamRetentionView } from "@/components/retention-panel";
import { TokenPanel } from "@/components/token-panel";
import Link from "next/link";
import { authOptions } from "@/lib/auth";
import { formatRelative } from "@/lib/format";
import { getAudit, getRetention, getTokens } from "@/lib/vault-instance";
import { pageViewer, teamNames, visibleArchives } from "@/lib/viewer";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Settings" };

const AUDIT_ROWS = 100;
const ACTION_LABELS: Record<string, string> = {
  "auth.sign_in": "Signed In",
  "token.create": "Created Token",
  "token.revoke": "Revoked Token",
  "archive.upload": "Uploaded",
  "archive.delete": "Deleted",
  "archive.download": "Downloaded",
  "retention.update": "Changed Retention",
  "retention.expire": "Expired",
};

export default async function SettingsPage() {
  const viewer = await pageViewer();
  const teams = teamNames(viewer);
  const adminTeams = viewer.teams.filter((grant) => grant.admin).map((grant) => grant.team);
  const archives = visibleArchives(viewer);
  const retention: TeamRetentionView[] = viewer.teams.map((grant) => ({
    team: grant.team,
    admin: grant.admin,
    rule: getRetention().get(grant.team),
    streams: [...new Set(archives.filter((meta) => meta.team === grant.team).map((meta) => meta.stream))],
  }));
  const audit = getAudit().read(teams, AUDIT_ROWS);

  return (
    <div className="page">
      <header className="pageHead">
        <h1 className="pageTitle">Settings</h1>
        {authOptions() && (
          <Link className="btn btn-ghost" href="/api/auth/signout" prefetch={false} title={viewer.email}>
            Sign Out
          </Link>
        )}
      </header>
      <TokenPanel tokens={getTokens().list(teams)} adminTeams={adminTeams} />
      <RetentionPanel teams={retention} />
      <section className="panel" aria-labelledby="audit-title">
        <header className="panelHead">
          <h2 id="audit-title" className="panelTitle">
            Audit Log
          </h2>
        </header>
        {audit.length > 0 && (
          <div className="tableScroll">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Who</th>
                  <th scope="col">Action</th>
                  <th scope="col">Team</th>
                  <th scope="col">Target</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((entry) => (
                  <tr key={`${entry.at}-${entry.target}-${entry.action}`}>
                    <td title={entry.at}>{formatRelative(entry.at)}</td>
                    <td>{entry.actor}</td>
                    <td>{ACTION_LABELS[entry.action]}</td>
                    <td>{entry.team}</td>
                    <td className="mono">{typeof entry.detail.name === "string" ? entry.detail.name : entry.target}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
