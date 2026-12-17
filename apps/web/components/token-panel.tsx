"use client";

import type { IngestTokenSummary } from "@ratcatcher/vault";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { formatRelative } from "@/lib/format";
import { responseError } from "@/lib/response-error";
import styles from "./settings-panels.module.css";

interface CreatedToken {
  token: string;
  record: IngestTokenSummary;
}

const MAX_TOKEN_NAME = 80;

function CreateTokenForm({ adminTeams, onError }: { adminTeams: string[]; onError: (message: string | null) => void }) {
  const router = useRouter();
  const [created, setCreated] = useState<CreatedToken | null>(null);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSaving(true);
    onError(null);
    const response = await fetch("/api/tokens", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: form.get("name"), team: form.get("team") }),
    });
    setSaving(false);
    if (!response.ok) {
      onError(await responseError(response));
      return;
    }
    setCreated((await response.json()) as CreatedToken);
    setCopied(false);
    router.refresh();
  }

  async function copy(text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(true);
  }

  return (
    <>
      <form className={styles.inlineForm} onSubmit={create}>
        <label className="field">
          <span className="fieldLabel">Name</span>
          <input className="fieldInput" name="name" required maxLength={MAX_TOKEN_NAME} placeholder="vector-prod" />
        </label>
        <label className="field">
          <span className="fieldLabel">Team</span>
          <select className="fieldSelect" name="team" defaultValue={adminTeams[0]}>
            {adminTeams.map((team) => (
              <option key={team}>{team}</option>
            ))}
          </select>
        </label>
        <button type="submit" className="btn btn-primary" disabled={saving}>
          Create Token
        </button>
      </form>
      {created && (
        <div className={styles.reveal} role="status">
          <span className="fieldLabel">Copy now. It won&apos;t be shown again.</span>
          <div className={styles.revealRow}>
            <code className={styles.secret}>{created.token}</code>
            <button type="button" className="btn" onClick={() => void copy(created.token)}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function TokenTable({
  tokens,
  adminTeams,
  onError,
}: {
  tokens: IngestTokenSummary[];
  adminTeams: string[];
  onError: (message: string | null) => void;
}) {
  const router = useRouter();

  async function revoke(token: IngestTokenSummary) {
    if (!window.confirm(`Revoke ${token.name}? Shippers using it start getting 401s.`)) return;
    const response = await fetch(`/api/tokens/${token.id}`, { method: "DELETE" });
    if (!response.ok) onError(await responseError(response));
    router.refresh();
  }

  return (
    <div className="tableScroll">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Team</th>
            <th scope="col">Id</th>
            <th scope="col">Created</th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {tokens.map((token) => (
            <tr key={token.id}>
              <td>{token.name}</td>
              <td>{token.team}</td>
              <td className="mono">rat_{token.id}_…</td>
              <td title={token.createdAt}>
                {formatRelative(token.createdAt)} by {token.createdBy}
              </td>
              <td className="right">
                {adminTeams.includes(token.team) && (
                  <button type="button" className="btn btn-danger" onClick={() => void revoke(token)}>
                    Revoke
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TokenPanel({ tokens, adminTeams }: { tokens: IngestTokenSummary[]; adminTeams: string[] }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="panel" aria-labelledby="tokens-title">
      <header className="panelHead">
        <h2 id="tokens-title" className="panelTitle">
          Ingest Tokens <span className="badge num">{tokens.length}</span>
        </h2>
      </header>
      {adminTeams.length > 0 && <CreateTokenForm adminTeams={adminTeams} onError={setError} />}
      {error && (
        <p className={`fieldError ${styles.message}`} role="alert">
          {error}
        </p>
      )}
      {tokens.length > 0 && <TokenTable tokens={tokens} adminTeams={adminTeams} onError={setError} />}
    </section>
  );
}
