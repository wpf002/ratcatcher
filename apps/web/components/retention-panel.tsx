"use client";

import type { TeamRetention } from "@ratcatcher/vault";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { responseError } from "@/lib/response-error";
import styles from "./settings-panels.module.css";

export interface TeamRetentionView {
  team: string;
  rule: TeamRetention;
  streams: string[];
  admin: boolean;
}

/** A blank days field means keep forever. */
function daysFrom(value: FormDataEntryValue | null): number | null {
  const text = typeof value === "string" ? value.trim() : "";
  return text === "" ? null : Number(text);
}

function TeamRetentionForm({ view }: { view: TeamRetentionView }) {
  const router = useRouter();
  const [status, setStatus] = useState<{ kind: "idle" | "saved" } | { kind: "error"; message: string }>({ kind: "idle" });
  const streams = [...new Set([...view.streams, ...Object.keys(view.rule.streams)])].sort();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const streamRules: Record<string, number> = {};
    for (const stream of streams) {
      const days = daysFrom(form.get(`stream:${stream}`));
      if (days !== null) streamRules[stream] = days;
    }
    const response = await fetch("/api/retention", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ team: view.team, defaultDays: daysFrom(form.get("defaultDays")), streams: streamRules }),
    });
    setStatus(response.ok ? { kind: "saved" } : { kind: "error", message: await responseError(response) });
    router.refresh();
  }

  const inputProps = { type: "number", min: 1, max: 3650, step: 1, inputMode: "numeric", disabled: !view.admin } as const;
  return (
    <form className={styles.retention} onSubmit={save} aria-label={`${view.team} retention`}>
      <h3 className={styles.teamName}>{view.team}</h3>
      <div className={styles.retentionGrid}>
        <label className="field">
          <span className="fieldLabel">All Streams (Days)</span>
          <input className="fieldInput" name="defaultDays" placeholder="Forever" defaultValue={view.rule.defaultDays ?? ""} {...inputProps} />
        </label>
        {streams.map((stream) => (
          <label className="field" key={stream}>
            <span className="fieldLabel">{stream} (Days)</span>
            <input
              className="fieldInput"
              name={`stream:${stream}`}
              placeholder="Team Default"
              defaultValue={view.rule.streams[stream] ?? ""}
              {...inputProps}
            />
          </label>
        ))}
      </div>
      {view.admin && (
        <div className={styles.formFoot}>
          <button type="submit" className="btn btn-primary">
            Save
          </button>
          <span aria-live="polite" className={status.kind === "error" ? "fieldError" : styles.saved}>
            {status.kind === "saved" && "Saved"}
            {status.kind === "error" && status.message}
          </span>
        </div>
      )}
    </form>
  );
}

export function RetentionPanel({ teams }: { teams: TeamRetentionView[] }) {
  return (
    <section className="panel" aria-labelledby="retention-title">
      <header className="panelHead">
        <h2 id="retention-title" className="panelTitle">
          Retention
        </h2>
      </header>
      {teams.map((view) => (
        <TeamRetentionForm key={view.team} view={view} />
      ))}
    </section>
  );
}
