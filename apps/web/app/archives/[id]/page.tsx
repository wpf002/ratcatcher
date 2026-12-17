import { archiveWeissman, compressionRatio, isArchiveId, VaultError } from "@ratcatcher/vault";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArchiveActions } from "@/components/archive-actions";
import { CompareBars } from "@/components/compare-bars";
import { InfoTip } from "@/components/info-tip";
import { RefreshWhile } from "@/components/refresh-while";
import { formatBytes, formatCount, formatMs, formatRatio } from "@/lib/format";
import { getVault } from "@/lib/vault-instance";
import styles from "./page.module.css";

export const dynamic = "force-dynamic";

function loadDetails(id: string) {
  if (!isArchiveId(id)) notFound();
  try {
    return getVault().details(id);
  } catch (err) {
    if (err instanceof VaultError && err.code === "not_found") notFound();
    throw err;
  }
}

export async function generateMetadata(props: PageProps<"/archives/[id]">): Promise<Metadata> {
  const { id } = await props.params;
  if (!isArchiveId(id)) return { title: "Archive" };
  try {
    return { title: getVault().get(id).name };
  } catch (err) {
    if (err instanceof VaultError) return { title: "Archive" };
    throw err;
  }
}

const LEVEL_LABELS = { fast: "Fast", default: "Default", max: "Max" } as const;

export default async function ArchivePage(props: PageProps<"/archives/[id]">) {
  const { id } = await props.params;
  const { meta, sha256, blocks } = loadDetails(id);
  const ratio = compressionRatio(meta.rawBytes, meta.packedBytes);
  const structured = blocks.filter((block) => block.info.mode === "structured");
  const patterns = structured.reduce((sum, block) => sum + block.info.templates, 0);
  const columns = structured.reduce((sum, block) => sum + block.info.columns, 0);
  const ours = { label: "Ratcatcher", bytes: meta.packedBytes, ms: meta.packMs, ours: true };
  const compressors = meta.baselines
    ? [
        { label: "gzip -9", bytes: meta.baselines.gzip.bytes, ms: meta.baselines.gzip.ms, ours: false },
        { label: "zstd -19", bytes: meta.baselines.zstd.bytes, ms: meta.baselines.zstd.ms, ours: false },
        ours,
      ]
    : [ours];
  const weissman = archiveWeissman(meta);

  return (
    <div className="page">
      <RefreshWhile active={meta.baselines === null} />
      <Link href="/" className={styles.back}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <path d="M8.5 3 4.5 7l4 4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        Vault
      </Link>
      <div className={styles.head}>
        <div>
          <p className="eyebrow">Archive</p>
          <h1 className={styles.title}>{meta.name}</h1>
          <div className={styles.meta}>
            <span className="badge badge-accent">{LEVEL_LABELS[meta.level]}</span>
            <span className="num">{formatCount(meta.lines)} lines</span>
            <time dateTime={meta.createdAt}>{new Date(meta.createdAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</time>
          </div>
        </div>
        <ArchiveActions id={meta.id} name={meta.name} />
      </div>

      <div className={styles.grid}>
        <section className={`panel ${styles.card}`} aria-labelledby="size-title">
          <div className={styles.cardHead}>
            <h2 id="size-title" className={styles.cardTitle}>
              Size
            </h2>
          </div>
          <dl className={styles.figures}>
            <div>
              <dt className="eyebrow">Ratio</dt>
              <dd className={`${styles.big} num`}>{formatRatio(ratio)}</dd>
            </div>
            <div>
              <dt className="eyebrow">Original</dt>
              <dd className="num">{formatBytes(meta.rawBytes)}</dd>
            </div>
            <div>
              <dt className="eyebrow">Packed</dt>
              <dd className="num">{formatBytes(meta.packedBytes)}</dd>
            </div>
          </dl>
          <CompareBars
            label="Size by compressor"
            rows={[
              { label: "Original", bytes: meta.rawBytes },
              ...compressors.map((c) => ({
                label: c.label,
                bytes: c.bytes,
                note: formatRatio(compressionRatio(meta.rawBytes, c.bytes)),
                primary: c.ours,
              })),
            ]}
          />
        </section>

        <section className={`panel ${styles.card}`} aria-labelledby="speed-title">
          <div className={styles.cardHead}>
            <h2 id="speed-title" className={styles.cardTitle}>
              Speed
            </h2>
          </div>
          <dl className={styles.figures}>
            <div>
              <dt className="eyebrow">
                Weissman
                <InfoTip label="How the Weissman score is calculated">
                  (ratio ÷ gzip ratio) × (log gzip time ÷ log pack time), with times in ms plus one. Above 1 beats gzip -9 on
                  this file.
                </InfoTip>
              </dt>
              <dd className={`${styles.big} num`}>{weissman === null ? "…" : weissman.toFixed(2)}</dd>
            </div>
            <div>
              <dt className="eyebrow">Pack Time</dt>
              <dd className="num">{formatMs(meta.packMs)}</dd>
            </div>
            <div>
              <dt className="eyebrow">Throughput</dt>
              <dd className="num">{formatBytes(meta.rawBytes / Math.max(meta.packMs / 1000, 0.001))}/s</dd>
            </div>
          </dl>
          <table className={styles.timing}>
            <thead>
              <tr>
                <th scope="col">Compressor</th>
                <th scope="col">Size</th>
                <th scope="col">Ratio</th>
                <th scope="col">Time</th>
              </tr>
            </thead>
            <tbody>
              {compressors.map((c) => (
                <tr key={c.label} className={c.ours ? styles.ours : undefined}>
                  <td>{c.label}</td>
                  <td>{formatBytes(c.bytes)}</td>
                  <td>{formatRatio(compressionRatio(meta.rawBytes, c.bytes))}</td>
                  <td>{formatMs(c.ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {meta.baselines === null && <p className={styles.pending}>Measuring gzip and zstd on the same bytes.</p>}
        </section>
      </div>

      <section aria-labelledby="blocks-title">
        <h2 id="blocks-title" className={styles.sectionTitle}>
          Blocks
        </h2>
        <div className={`panel ${styles.tablePanel}`}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Block</th>
                <th scope="col">Layout</th>
                <th scope="col" className="right">Lines</th>
                <th scope="col" className="right">Original</th>
                <th scope="col" className="right">Packed</th>
                <th scope="col" className="right">Patterns</th>
                <th scope="col" className="right">Columns</th>
              </tr>
            </thead>
            <tbody>
              {blocks.map((block) => (
                <tr key={block.index}>
                  <td className="num">{block.index + 1}</td>
                  <td>
                    <span className={`badge ${block.info.mode === "structured" ? "badge-accent" : ""}`}>
                      {block.info.mode === "structured" ? "Patterns" : "Plain"}
                    </span>
                  </td>
                  <td className="right">{formatCount(block.lines)}</td>
                  <td className="right">{formatBytes(block.rawBytes)}</td>
                  <td className="right">{formatBytes(block.packedBytes)}</td>
                  <td className="right">{formatCount(block.info.templates)}</td>
                  <td className="right">{formatCount(block.info.columns)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={styles.sha}>
          SHA-256 {sha256} · {formatCount(patterns)} patterns across {formatCount(columns)} columns
        </p>
      </section>
    </div>
  );
}
