"use client";

import { useEffect, useId, useRef, useState } from "react";
import styles from "./upload-button.module.css";
import { PACK_LEVELS, useUploads } from "./upload-context";

export function UploadButton({ label = "Upload" }: { label?: string }) {
  const { openPicker, level, setLevel } = useUploads();
  const [open, setOpen] = useState(false);
  const [pulsing, setPulsing] = useState(false);
  const groupRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent && event.key !== "Escape") return;
      if (event instanceof MouseEvent && groupRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div className={styles.group} ref={groupRef}>
      <button
        type="button"
        className={`btn btn-primary ${pulsing ? "pulse" : ""}`}
        onClick={() => {
          setPulsing(true);
          openPicker();
        }}
        onAnimationEnd={() => setPulsing(false)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 11V2M4 5.5 8 2l4 3.5M2.5 11v2.5h11V11" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className={styles.label}>{label}</span>
      </button>
      <button
        type="button"
        className={`btn ${styles.toggle}`}
        aria-label="Pack Level"
        title="Pack Level"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2.5 4h11M2.5 8h11M2.5 12h11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <circle cx="5.5" cy="4" r="1.6" fill="var(--btn-bg)" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="10.5" cy="8" r="1.6" fill="var(--btn-bg)" stroke="currentColor" strokeWidth="1.5" />
          <circle cx="7" cy="12" r="1.6" fill="var(--btn-bg)" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>
      {open && (
        <fieldset id={menuId} className={styles.menu}>
          <legend className={`eyebrow ${styles.legend}`}>Pack Level</legend>
          {PACK_LEVELS.map((option) => (
            <label key={option.value} className={styles.option}>
              <input
                type="radio"
                name="pack-level"
                value={option.value}
                checked={level === option.value}
                onChange={() => {
                  setLevel(option.value);
                  setOpen(false);
                }}
              />
              <span className={styles.label}>{option.label}</span>
              <span className={styles.hint}>{option.hint}</span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}
