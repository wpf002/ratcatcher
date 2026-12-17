import { formatBytes } from "@/lib/format";
import styles from "./compare-bars.module.css";

export interface CompareRow {
  label: string;
  bytes: number;
  note?: string;
  primary?: boolean;
}

/** The smallest visible bar, as a share of the largest, so a tiny archive still shows up. */
const MIN_SHARE = 0.006;

export function CompareBars({ rows, label }: { rows: CompareRow[]; label: string }) {
  const largest = Math.max(...rows.map((row) => row.bytes), 1);
  return (
    <ul className={styles.list} aria-label={label}>
      {rows.map((row, index) => (
        <li key={row.label} className={`${styles.row} ${row.primary ? styles.primary : ""}`}>
          <span className={styles.label}>{row.label}</span>
          <span className={`${styles.value} num`}>
            {formatBytes(row.bytes)}
            {row.note && <span className={styles.note}>{row.note}</span>}
          </span>
          <div className={styles.track} aria-hidden="true">
            <div
              className={styles.fill}
              style={{
                transform: `scaleX(${Math.max(row.bytes / largest, MIN_SHARE)})`,
                animationDelay: `${index * 80}ms`,
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
