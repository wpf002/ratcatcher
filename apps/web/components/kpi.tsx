import type { ReactNode } from "react";
import styles from "./kpi.module.css";

export function Kpi(props: { label: string; value: string; detail?: string; accent?: boolean; tip?: ReactNode }) {
  return (
    <div className={`panel ${styles.kpi}`}>
      <dt className={styles.label}>
        {props.label}
        {props.tip}
      </dt>
      <dd className={`${styles.value} ${props.accent ? styles.accent : ""} num`}>{props.value}</dd>
      {props.detail && <dd className={`${styles.detail} num`}>{props.detail}</dd>}
    </div>
  );
}
