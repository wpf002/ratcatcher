"use client";

import { useEffect, useRef, useState } from "react";
import { LogoMark } from "./logo";
import styles from "./drop-overlay.module.css";
import { PACK_LEVELS, useUploads } from "./upload-context";

const carriesFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;

export function DropOverlay({ onDrop }: { onDrop: (files: File[]) => void }) {
  const [active, setActive] = useState(false);
  const depth = useRef(0);
  const { level } = useUploads();

  useEffect(() => {
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth.current += 1;
      setActive(true);
    };
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      depth.current = Math.max(depth.current - 1, 0);
      if (depth.current === 0) setActive(false);
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth.current = 0;
      setActive(false);
      onDrop(Array.from(event.dataTransfer?.files ?? []));
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [onDrop]);

  if (!active) return null;
  const levelLabel = PACK_LEVELS.find((option) => option.value === level)?.label ?? level;
  return (
    <div className={styles.overlay} aria-hidden="true">
      <div className={styles.target}>
        <LogoMark size={48} />
        <p className={styles.title}>Drop To Pack</p>
        <p className={styles.hint}>Level: {levelLabel}</p>
      </div>
    </div>
  );
}
