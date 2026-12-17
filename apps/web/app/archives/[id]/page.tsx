import { archiveWeissman, compressionRatio, isArchiveId, VaultError } from "@ratcatcher/vault";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArchiveActions } from "@/components/archive-actions";
import { CompareBars } from "@/components/compare-bars";
import { InfoTip } from "@/components/info-tip";
import { Kpi } from "@/components/kpi";
import { RefreshWhile } from "@/components/refresh-while";
import { formatBytes, formatCount, formatMs, formatRatio } from "@/lib/format";
import { getVault } from "@/lib/vault-instance";
import { isAdmin, pageViewer, viewerArchive } from "@/lib/viewer";
import styles from "./page.module.css";

export const dynamic = "force-dynamic";

async function loadDetails(id: string) {
  if (!isArchiveId(id)) notFound();
  const viewer = await pageViewer();
  try {
    viewerArchive(viewer, id);
    return { ...(await getVault().details(id)), viewer };
  } catch (err) {
    if (err instanceof VaultError && err.code === "not_found") notFound();
    throw err;
  }
}

export async function generateMetadata(props: PageProps<"/archives/[id]">): Promise<Metadata> {
  const { id } = await props.params;
  if (!isArchiveId(id)) return { title: "Archive" };
  try {
    return { title: viewerArchive(await pageViewer(), id).name };
  } catch (err) {
    if (err instanceof VaultError) return { title: "Archive" };
    throw err;
  }
}

/** Guards throughput against a zero pack time on tiny files. */
const MIN_SECONDS = 0.001;

const LEVEL_LABELS = { fast: "Fast", default: "Default", max: "Max" } as const;

export default async function ArchivePage(props: PageProps<"/archives/[id]">) {
  const { id } = await props.params;
  const { meta, sha256, blocks, viewer } = await loadDetails(id);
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
      <header className="pageHead">
        <div className={styles.headText}>
          <nav className="crumbs" aria-label="Breadcrumb">
            <Link href="/">Overview</Link>
            <span className="crumbSep" aria-hidden="true">
              /
            </span>
            <h1 className={styles.title}>{meta.name}</h1>
          </nav>
          <div className={styles.meta}>
            <span className="badge badge-accent">{LEVEL_LABELS[meta.level]}</span>
            <span className="num">{formatCount(meta.lines)} lines</span>
            <span aria-hidden="true">·</span>
            <time dateTime={meta.createdAt}>{new Date(meta.createdAt).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</time>
          </div>
        </div>
        <ArchiveActions id={meta.id} name={meta.name} canDelete={isAdmin(viewer, meta.team)} />
      </header>

      <dl className="kpis">
        <Kpi label="Compression" value={formatRatio(ratio)} detail={`${formatBytes(meta.rawBytes)} → ${formatBytes(meta.packedBytes)}`} accent />
        <Kpi
          label="Vs Zstd -19"
          value={meta.baselines ? `${formatRatio(compressionRatio(meta.baselines.zstd.bytes, meta.packedBytes))} smaller` : "Measuring"}
          detail={meta.baselines ? `${formatBytes(meta.baselines.zstd.bytes)} → ${formatBytes(meta.packedBytes)}` : undefined}
        />
        <Kpi
          label="Weissman"
          value={weissman === null ? "Measuring" : weissman.toFixed(2)}
          detail="1.00 = gzip -9"
          tip={
            <InfoTip label="How the Weissman score is calculated">
              (ratio ÷ gzip ratio) × (log gzip time ÷ log pack time), with times in ms plus one. Above 1 beats gzip -9 on this file.
            </InfoTip>
          }
        />
        <Kpi label="Throughput" value={`${formatBytes(meta.rawBytes / Math.max(meta.packMs / 1000, MIN_SECONDS))}/s`} detail={`Packed in ${formatMs(meta.packMs)}`} />
      </dl>

      <div className={styles.grid}>
        <section className="panel" aria-labelledby="size-title">
          <div className="panelHead">
            <h2 id="size-title" className="panelTitle">
              Size By Compressor
            </h2>
          </div>
          <div className="panelBody">
            <CompareBars
              label="Size by compressor"
              rows={[
                { label: "Original", bytes: meta.rawBytes, tone: "original" },
                ...compressors.map((c) => ({
                  label: c.label,
                  bytes: c.bytes,
                  note: formatRatio(compressionRatio(meta.rawBytes, c.bytes)),
                  tone: c.ours ? ("ours" as const) : ("baseline" as const),
                })),
              ]}
            />
          </div>
        </section>

        <section className="panel" aria-labelledby="speed-title">
          <div className="panelHead">
            <h2 id="speed-title" className="panelTitle">
              Timing
            </h2>
            {meta.baselines === null && <span className="badge">Measuring</span>}
          </div>
          <div className="tableScroll">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Compressor</th>
                  <th scope="col" className="right">Size</th>
                  <th scope="col" className="right">Ratio</th>
                  <th scope="col" className="right">Time</th>
                </tr>
              </thead>
              <tbody>
                {compressors.map((c) => (
                  <tr key={c.label} className={c.ours ? styles.ours : undefined}>
                    <td className="mono">{c.label}</td>
                    <td className="right">{formatBytes(c.bytes)}</td>
                    <td className="right">{formatRatio(compressionRatio(meta.rawBytes, c.bytes))}</td>
                    <td className="right">{formatMs(c.ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="panel" aria-labelledby="blocks-title">
        <div className="panelHead">
          <h2 id="blocks-title" className="panelTitle">
            Blocks <span className="badge num">{formatCount(blocks.length)}</span>
          </h2>
          <span className={`${styles.muted} num`}>
            {formatCount(patterns)} patterns · {formatCount(columns)} columns
          </span>
        </div>
        <div className="tableScroll">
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
          <span className={styles.shaLabel}>SHA-256</span> {sha256}
        </p>
      </section>
    </div>
  );
}
