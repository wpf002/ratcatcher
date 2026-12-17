"use client";

import Link from "next/link";
import { formatBytes, formatRatio } from "@/lib/format";
import { type UploadItem, useUploads } from "./upload-context";
import styles from "./upload-tray.module.css";

function Status({ item }: { item: UploadItem }) {
  switch (item.phase) {
    case "uploading":
      return <span className={`${styles.status} num`}>{Math.round(item.progress * 100)}%</span>;
    case "packing":
      return <span className={styles.status}>Packing and Checking</span>;
    case "done":
      return item.archive ? (
        <span className={`${styles.status} ${styles.done} num`}>
          {formatBytes(item.archive.rawBytes)} to {formatBytes(item.archive.packedBytes)},{" "}
          {formatRatio(item.archive.rawBytes / item.archive.packedBytes)}
        </span>
      ) : null;
    case "error":
      return <span className={`${styles.status} ${styles.error}`}>{item.error}</span>;
  }
}

function Progress({ item }: { item: UploadItem }) {
  if (item.phase === "done" || item.phase === "error") return null;
  const packing = item.phase === "packing";
  return (
    <div
      className={styles.track}
      role="progressbar"
      aria-label={`${item.name} upload`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={packing ? undefined : Math.round(item.progress * 100)}
      aria-valuetext={packing ? "Packing" : undefined}
    >
      <div
        className={`${styles.fill} ${packing ? styles.indeterminate : ""}`}
        style={packing ? undefined : { transform: `scaleX(${item.progress})` }}
      />
    </div>
  );
}

export function UploadTray() {
  const { uploads, dismiss } = useUploads();
  if (uploads.length === 0) return null;
  return (
    <ul className={styles.tray} aria-live="polite" aria-label="Uploads">
      {uploads.map((item) => (
        <li key={item.key} className={styles.item}>
          <div className={styles.row}>
            <span className={styles.name} title={item.name}>
              {item.name}
            </span>
            {item.phase === "done" && item.archive && (
              <Link className={styles.open} href={`/archives/${item.archive.id}`} onClick={() => dismiss(item.key)}>
                Open
              </Link>
            )}
            {(item.phase === "done" || item.phase === "error") && (
              <button
                type="button"
                className={`btn btn-ghost ${styles.close}`}
                aria-label={`Dismiss ${item.name}`}
                onClick={() => dismiss(item.key)}
              >
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <path d="m3 3 6 6M9 3 3 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            )}
          </div>
          <Status item={item} />
          <Progress item={item} />
        </li>
      ))}
    </ul>
  );
}
