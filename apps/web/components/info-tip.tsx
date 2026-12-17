import { type ReactNode, useId } from "react";
import styles from "./info-tip.module.css";

export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  return (
    <span className={styles.wrap}>
      <button type="button" className={styles.trigger} aria-label={label} aria-describedby={id}>
        ?
      </button>
      <span role="tooltip" id={id} className={styles.bubble}>
        {children}
      </span>
    </span>
  );
}
