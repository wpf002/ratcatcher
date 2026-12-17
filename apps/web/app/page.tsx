import { type ArchiveMeta, archiveWeissman, compressionRatio, S3_PRICE_PER_GB_MONTH, summarize } from "@ratcatcher/vault";
import Link from "next/link";
import { CompareBars } from "@/components/compare-bars";
import { InfoTip } from "@/components/info-tip";
import { Kpi } from "@/components/kpi";
import { RefreshWhile } from "@/components/refresh-while";
import { UploadButton } from "@/components/upload-button";
import { formatBytes, formatCount, formatPercent, formatRatio, formatRelative, formatUsd } from "@/lib/format";
import { getVault } from "@/lib/vault-instance";
import { pageViewer, visibleArchives } from "@/lib/viewer";
import styles from "./page.module.css";

export const dynamic = "force-dynamic";

/** Below one cent the monthly figure reads as $0.00, which says nothing. */
const MIN_SHOWN_USD = 0.01;

function EmptyVault() {
  return (
    <section className={`panel ${styles.empty}`} aria-labelledby="empty-title">
      <svg width="40" height="40" viewBox="0 0 16 16" aria-hidden="true" className={styles.emptyIcon}>
        <path d="M8 10.5V2.5M4.5 5.5 8 2l3.5 3.5M2.5 10.5v3h11v-3" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <h2 id="empty-title" className={styles.emptyTitle}>
        Drop A Log File
      </h2>
      <p className={styles.emptyHint}>Anywhere on this page, or pick one.</p>
      <UploadButton label="Upload Log" />
    </section>
  );
}

function Measuring() {
  return <span className={styles.muted}>Measuring</span>;
}

function VersusZstd({ meta }: { meta: ArchiveMeta }) {
  if (meta.baselines === null) return <Measuring />;
  const zstd = meta.baselines.zstd.bytes;
  const smaller = meta.packedBytes < zstd;
  const diff = Math.abs(zstd - meta.packedBytes);
  return (
    <span className={smaller ? styles.better : styles.worse}>
      {smaller ? "−" : "+"}
      {formatPercent(diff, zstd)}
    </span>
  );
}

function ArchiveTable({ archives }: { archives: ArchiveMeta[] }) {
  return (
    <section className="panel" aria-labelledby="archives-title">
      <div className="panelHead">
        <h2 id="archives-title" className="panelTitle">
          Archives <span className={`badge num`}>{formatCount(archives.length)}</span>
        </h2>
      </div>
      <div className="tableScroll">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Stream</th>
              <th scope="col" className="right">Lines</th>
              <th scope="col" className="right">Original</th>
              <th scope="col" className="right">Packed</th>
              <th scope="col" className="right">Ratio</th>
              <th scope="col" className="right">Vs Zstd</th>
              <th scope="col" className="right">Weissman</th>
              <th scope="col" className="right">Added</th>
            </tr>
          </thead>
          <tbody>
            {archives.map((meta) => (
              <tr key={meta.id} className={styles.row}>
                <td>
                  <div className={styles.nameCell}>
                    <Link className={styles.nameLink} href={`/archives/${meta.id}`} title={meta.name}>
                      {meta.name}
                    </Link>
                    {meta.level !== "default" && <span className="badge">{meta.level === "max" ? "Max" : "Fast"}</span>}
                  </div>
                </td>
                <td className={styles.muted}>{meta.stream}</td>
                <td className="right">{formatCount(meta.lines)}</td>
                <td className="right">{formatBytes(meta.rawBytes)}</td>
                <td className="right">{formatBytes(meta.packedBytes)}</td>
                <td className={`right ${styles.ratioCell}`}>{formatRatio(compressionRatio(meta.rawBytes, meta.packedBytes))}</td>
                <td className="right">
                  <VersusZstd meta={meta} />
                </td>
                <td className="right">{archiveWeissman(meta)?.toFixed(2) ?? <Measuring />}</td>
                <td className="right">
                  <time dateTime={meta.createdAt} title={meta.createdAt} className={styles.muted}>
                    {formatRelative(meta.createdAt)}
                  </time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default async function VaultPage() {
  const viewer = await pageViewer();
  const archives = visibleArchives(viewer);
  // Damaged records carry no readable team, so only admins hear about them.
  const unreadable = viewer.teams.some((grant) => grant.admin) ? getVault().list().unreadable : [];
  const summary = summarize(archives);
  const { measured } = summary;
  const measuring = archives.some((meta) => meta.baselines === null);

  return (
    <div className="page">
      <RefreshWhile active={measuring} />
      <header className="pageHead">
        <h1 className="pageTitle">Overview</h1>
      </header>
      {unreadable.length > 0 && (
        <p className={styles.warning} role="alert">
          {unreadable.length} archive {unreadable.length === 1 ? "record is" : "records are"} damaged and hidden:{" "}
          {unreadable.join(", ")}. Restore them from a backup of the data folder or delete the files.
        </p>
      )}
      {archives.length === 0 ? (
        <EmptyVault />
      ) : (
        <>
          <dl className="kpis">
            <Kpi label="Compression" value={formatRatio(summary.ratio)} detail={`${formatBytes(summary.rawBytes)} → ${formatBytes(summary.packedBytes)}`} accent />
            <Kpi
              label="Vs Zstd -19"
              value={measured.archives > 0 ? `${formatRatio(compressionRatio(measured.zstdBytes, measured.packedBytes))} smaller` : "Measuring"}
              detail={measured.archives > 0 ? `${formatBytes(measured.zstdBytes)} → ${formatBytes(measured.packedBytes)}` : undefined}
            />
            <Kpi label="Saved" value={formatBytes(summary.savedBytes)} detail={summary.savedPerMonthUsd >= MIN_SHOWN_USD ? `${formatUsd(summary.savedPerMonthUsd)} per month` : undefined}
              tip={
                summary.savedPerMonthUsd >= MIN_SHOWN_USD ? (
                  <InfoTip label="How savings are priced">
                    Bytes saved priced at S3 Standard, ${S3_PRICE_PER_GB_MONTH} per GB-month. Your storage bill may differ.
                  </InfoTip>
                ) : undefined
              }
            />
            <Kpi label="Lines" value={formatCount(summary.lines)} detail={`${formatCount(summary.archives)} ${summary.archives === 1 ? "archive" : "archives"}`} />
          </dl>
          <section className="panel" aria-labelledby="compare-title">
            <div className="panelHead">
              <div className="panelTitle">
                <h2 id="compare-title" className="panelTitle">
                  Size By Compressor
                </h2>
                <InfoTip label="How the comparison is measured">
                  gzip -9 and zstd -19 run on the exact bytes of every upload, right after packing.
                  {measured.archives < summary.archives && ` ${summary.archives - measured.archives} newest still measuring.`}
                </InfoTip>
              </div>
              <span className={styles.muted}>All archives</span>
            </div>
            <div className="panelBody">
              {measured.archives === 0 ? (
                <p className={styles.muted}>Measuring gzip and zstd</p>
              ) : (
                <CompareBars
                  label="Total size by compressor"
                  rows={[
                    { label: "Original", bytes: measured.rawBytes, tone: "original" },
                    { label: "gzip -9", bytes: measured.gzipBytes, note: formatRatio(compressionRatio(measured.rawBytes, measured.gzipBytes)), tone: "baseline" },
                    { label: "zstd -19", bytes: measured.zstdBytes, note: formatRatio(compressionRatio(measured.rawBytes, measured.zstdBytes)), tone: "baseline" },
                    { label: "Ratcatcher", bytes: measured.packedBytes, note: formatRatio(compressionRatio(measured.rawBytes, measured.packedBytes)), tone: "ours" },
                  ]}
                />
              )}
            </div>
          </section>
          <ArchiveTable archives={archives} />
        </>
      )}
    </div>
  );
}
