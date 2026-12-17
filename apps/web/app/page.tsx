import { type ArchiveMeta, archiveWeissman, compressionRatio, S3_PRICE_PER_GB_MONTH, summarize } from "@ratcatcher/vault";
import Link from "next/link";
import { CompareBars } from "@/components/compare-bars";
import { InfoTip } from "@/components/info-tip";
import { RefreshWhile } from "@/components/refresh-while";
import { UploadButton } from "@/components/upload-button";
import { formatBytes, formatCount, formatPercent, formatRatio, formatRelative, formatUsd } from "@/lib/format";
import { getVault } from "@/lib/vault-instance";
import styles from "./page.module.css";

export const dynamic = "force-dynamic";

/** Below one cent the monthly figure reads as $0.00, which says nothing. */
const MIN_SHOWN_USD = 0.01;

function EmptyVault() {
  return (
    <section className={styles.empty} aria-labelledby="empty-title">
      <h1 id="empty-title" className={styles.emptyTitle}>
        Drop A Log File
      </h1>
      <p className={styles.emptyHint}>Anywhere on this page. Plain text, any size up to the upload limit.</p>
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
    <section aria-labelledby="archives-title">
      <div className={styles.sectionHead}>
        <h2 id="archives-title" className={styles.sectionTitle}>
          Archives
        </h2>
      </div>
      <div className={styles.tableWrap}>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col" className="right">Lines</th>
              <th scope="col" className="right">Original</th>
              <th scope="col" className="right">Packed</th>
              <th scope="col" className="right">Ratio</th>
              <th scope="col" className="right">
                Vs Zstd
              </th>
              <th scope="col" className="right">
                Weissman
              </th>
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

export default function VaultPage() {
  const { archives, unreadable } = getVault().list();
  const summary = summarize(archives);
  const { measured } = summary;
  const measuring = archives.some((meta) => meta.baselines === null);

  return (
    <div className="page">
      <RefreshWhile active={measuring} />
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
          <section className={styles.hero} aria-labelledby="vault-title">
            <div className={styles.headline}>
              <h1 id="vault-title" className="eyebrow">
                Vault
              </h1>
              <p className={`${styles.ratioValue} num`} aria-label={`${formatRatio(summary.ratio)} smaller than raw`}>
                {formatRatio(summary.ratio).replace("×", "")}
                <span className={styles.times}>×</span>
              </p>
              <p className={`${styles.ratioLine} num`}>
                {formatBytes(summary.rawBytes)}
                <span aria-hidden="true" className={styles.arrow}>
                  →
                </span>
                <span className="sr-only"> packed to </span>
                <strong>{formatBytes(summary.packedBytes)}</strong>
              </p>
            </div>
            <div className={styles.compare}>
              <div className={styles.compareHead}>
                <h2 className={styles.compareTitle}>Same Logs, Four Ways</h2>
                <InfoTip label="How the comparison is measured">
                  gzip -9 and zstd -19 run on the exact bytes of every upload, right after packing.
                  {measured.archives < summary.archives &&
                    ` ${summary.archives - measured.archives} newest still measuring.`}
                </InfoTip>
              </div>
              {measured.archives === 0 ? (
                <p className={styles.muted}>Measuring gzip and zstd</p>
              ) : (
                <CompareBars
                  label="Total size by compressor"
                  rows={[
                    { label: "Original", bytes: measured.rawBytes, tone: "original" },
                    { label: "gzip -9", bytes: measured.gzipBytes, note: formatRatio(compressionRatio(measured.rawBytes, measured.gzipBytes)), tone: "baseline" },
                    { label: "zstd -19", bytes: measured.zstdBytes, note: formatRatio(compressionRatio(measured.rawBytes, measured.zstdBytes)), tone: "baseline" },
                    {
                      label: "Ratcatcher",
                      bytes: measured.packedBytes,
                      note: formatRatio(compressionRatio(measured.rawBytes, measured.packedBytes)),
                      tone: "ours",
                    },
                  ]}
                />
              )}
            </div>
          </section>
          <dl className={styles.strip}>
            <div className={styles.stat}>
              <dt>Archives</dt>
              <dd className="num">{formatCount(summary.archives)}</dd>
            </div>
            <div className={styles.stat}>
              <dt>Lines</dt>
              <dd className="num">{formatCount(summary.lines)}</dd>
            </div>
            <div className={styles.stat}>
              <dt>Saved</dt>
              <dd className="num">{formatBytes(summary.savedBytes)}</dd>
            </div>
            {measured.archives > 0 && (
              <div className={styles.stat}>
                <dt>Smaller Than Zstd</dt>
                <dd className="num">{formatRatio(compressionRatio(measured.zstdBytes, measured.packedBytes))}</dd>
              </div>
            )}
            {summary.savedPerMonthUsd >= MIN_SHOWN_USD && (
              <div className={styles.stat}>
                <dt>
                  Saved Per Month
                  <InfoTip label="How savings are priced">
                    Bytes saved priced at S3 Standard, ${S3_PRICE_PER_GB_MONTH} per GB-month. Your storage bill may differ.
                  </InfoTip>
                </dt>
                <dd className="num">{formatUsd(summary.savedPerMonthUsd)}</dd>
              </div>
            )}
          </dl>
          <ArchiveTable archives={archives} />
        </>
      )}
    </div>
  );
}
