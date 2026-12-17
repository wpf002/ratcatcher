import Link from "next/link";
import styles from "./status.module.css";

export default function NotFound() {
  return (
    <div className="page">
      <div className={styles.wrap}>
        <p className="eyebrow">404</p>
        <h1 className={styles.title}>Not Here</h1>
        <p className={styles.body}>That archive was deleted or never existed.</p>
        <Link href="/" className="btn btn-primary">
          Back To Vault
        </Link>
      </div>
    </div>
  );
}
