"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { formatMs } from "@/lib/format";
import styles from "./archive-actions.module.css";

type VerifyState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; ok: boolean; ms: number; message: string }
  | { status: "failed"; message: string };

interface VerifyResponse {
  ok: boolean;
  ms: number;
  message: string;
}

async function errorMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch((err: unknown) => {
    if (err instanceof SyntaxError) return null;
    throw err;
  });
  if (body && typeof body === "object" && "error" in body && typeof body.error === "string") return body.error;
  return `Request failed (${response.status}).`;
}

export function ArchiveActions({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [verify, setVerify] = useState<VerifyState>({ status: "idle" });
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function runVerify() {
    setVerify({ status: "running" });
    try {
      const response = await fetch(`/api/archives/${id}/verify`, { method: "POST" });
      if (!response.ok) {
        setVerify({ status: "failed", message: await errorMessage(response) });
        return;
      }
      const result = (await response.json()) as VerifyResponse;
      setVerify({ status: "done", ...result });
    } catch (err) {
      setVerify({ status: "failed", message: err instanceof Error ? err.message : "Verify failed." });
    }
  }

  async function confirmDelete() {
    setDeleting(true);
    setDeleteError(null);
    try {
      const response = await fetch(`/api/archives/${id}`, { method: "DELETE" });
      if (!response.ok) {
        setDeleteError(await errorMessage(response));
        setDeleting(false);
        return;
      }
      dialogRef.current?.close();
      router.push("/");
      router.refresh();
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Delete failed.");
      setDeleting(false);
    }
  }

  return (
    <div className={styles.actions}>
      <a className="btn" href={`/api/archives/${id}/download?format=original`} download>
        Download Log
      </a>
      <a className="btn" href={`/api/archives/${id}/download?format=rat`} download>
        Download .rat
      </a>
      <button type="button" className="btn" onClick={runVerify} disabled={verify.status === "running"}>
        {verify.status === "running" && <span className={styles.spinner} aria-hidden="true" />}
        Verify
      </button>
      <span className={styles.divider} aria-hidden="true" />
      <button type="button" className="btn btn-danger" onClick={() => dialogRef.current?.showModal()}>
        Delete
      </button>

      <p className={styles.result} aria-live="polite">
        {verify.status === "done" && (
          <span className={verify.ok ? styles.ok : styles.bad}>
            {verify.ok ? "✓ " : "✗ "}
            {verify.message} {formatMs(verify.ms)}
          </span>
        )}
        {verify.status === "failed" && <span className={styles.bad}>{verify.message}</span>}
      </p>

      <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="delete-title">
        <h2 id="delete-title" className={styles.dialogTitle}>
          Delete Archive?
        </h2>
        <p className={styles.dialogBody}>
          {name} and its packed copy are removed from this server. This can&apos;t be undone. Download it first if you need it.
        </p>
        {deleteError && (
          <p className={styles.bad} role="alert">
            {deleteError}
          </p>
        )}
        <div className={styles.dialogActions}>
          <button type="button" className="btn btn-ghost" onClick={() => dialogRef.current?.close()} autoFocus>
            Cancel
          </button>
          <button type="button" className="btn btn-danger" onClick={confirmDelete} disabled={deleting}>
            {deleting && <span className={styles.spinner} aria-hidden="true" />}
            Delete
          </button>
        </div>
      </dialog>
    </div>
  );
}
