"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DropOverlay } from "./drop-overlay";
import { PACK_LEVELS, type PackedArchive, type PackLevel, UploadContext, type UploadItem } from "./upload-context";
import { UploadTray } from "./upload-tray";

const LEVEL_STORAGE_KEY = "ratcatcher.level";
const DEFAULT_LEVEL: PackLevel = "default";
const DONE_VISIBLE_MS = 8000;
const CREATED = 201;

function isPackLevel(value: string | null): value is PackLevel {
  return PACK_LEVELS.some((option) => option.value === value);
}

function readStoredLevel(): PackLevel {
  const stored = window.localStorage.getItem(LEVEL_STORAGE_KEY);
  return isPackLevel(stored) ? stored : DEFAULT_LEVEL;
}

function subscribeToLevel(onChange: () => void): () => void {
  const listener = (event: StorageEvent) => {
    if (event.key === LEVEL_STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

function readError(xhr: XMLHttpRequest): string {
  try {
    const body: unknown = JSON.parse(xhr.responseText);
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") return body.error;
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }
  return xhr.status === 0 ? "The connection dropped. Check the server is running and try again." : `Upload failed (${xhr.status}).`;
}

export function UploadProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const level = useSyncExternalStore(subscribeToLevel, readStoredLevel, () => DEFAULT_LEVEL);
  const inputRef = useRef<HTMLInputElement>(null);

  const setLevel = useCallback((next: PackLevel) => {
    window.localStorage.setItem(LEVEL_STORAGE_KEY, next);
    window.dispatchEvent(new StorageEvent("storage", { key: LEVEL_STORAGE_KEY }));
  }, []);

  const patch = useCallback((key: string, changes: Partial<UploadItem>) => {
    setUploads((items) => items.map((item) => (item.key === key ? { ...item, ...changes } : item)));
  }, []);

  const dismiss = useCallback((key: string) => {
    setUploads((items) => items.filter((item) => item.key !== key));
  }, []);

  const uploadOne = useCallback(
    (file: File) => {
      const key = crypto.randomUUID();
      setUploads((items) => [...items, { key, name: file.name, size: file.size, phase: "uploading", progress: 0 }]);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/archives?level=${level}`);
      xhr.setRequestHeader("content-type", "application/octet-stream");
      xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable) return;
        const progress = event.loaded / event.total;
        patch(key, progress >= 1 ? { progress: 1, phase: "packing" } : { progress });
      };
      xhr.upload.onload = () => patch(key, { progress: 1, phase: "packing" });
      xhr.onerror = () => patch(key, { phase: "error", error: readError(xhr) });
      xhr.onload = () => {
        if (xhr.status !== CREATED) {
          patch(key, { phase: "error", error: readError(xhr) });
          return;
        }
        const archive = JSON.parse(xhr.responseText) as PackedArchive;
        patch(key, { phase: "done", archive });
        router.refresh();
        window.setTimeout(() => dismiss(key), DONE_VISIBLE_MS);
      };
      xhr.send(file);
    },
    [dismiss, level, patch, router],
  );

  const uploadFiles = useCallback(
    (files: Iterable<File>) => {
      for (const file of files) uploadOne(file);
    },
    [uploadOne],
  );


  const openPicker = useCallback(() => inputRef.current?.click(), []);

  const value = useMemo(
    () => ({ uploads, level, setLevel, openPicker, uploadFiles, dismiss }),
    [uploads, level, setLevel, openPicker, uploadFiles, dismiss],
  );

  return (
    <UploadContext.Provider value={value}>
      {children}
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        aria-hidden="true"
        tabIndex={-1}
        onChange={(event) => {
          if (event.target.files) uploadFiles(Array.from(event.target.files));
          event.target.value = "";
        }}
      />
      <DropOverlay onDrop={uploadFiles} />
      <UploadTray />
    </UploadContext.Provider>
  );
}
