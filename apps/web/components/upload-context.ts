"use client";

import { createContext, useContext } from "react";

export const PACK_LEVELS = [
  { value: "fast", label: "Fast", hint: "zstd 3 per column" },
  { value: "default", label: "Default", hint: "zstd 19 per column" },
  { value: "max", label: "Max", hint: "Adds Brotli 11, slowest" },
] as const;

export type PackLevel = (typeof PACK_LEVELS)[number]["value"];

export interface PackedArchive {
  id: string;
  name: string;
  rawBytes: number;
  packedBytes: number;
}

export type UploadPhase = "uploading" | "packing" | "done" | "error";

export interface UploadItem {
  key: string;
  name: string;
  size: number;
  phase: UploadPhase;
  progress: number;
  archive?: PackedArchive;
  error?: string;
}

interface UploadContextValue {
  uploads: UploadItem[];
  level: PackLevel;
  setLevel: (level: PackLevel) => void;
  openPicker: () => void;
  uploadFiles: (files: Iterable<File>) => void;
  dismiss: (key: string) => void;
}

export const UploadContext = createContext<UploadContextValue | null>(null);
export function useUploads(): UploadContextValue {
  const context = useContext(UploadContext);
  if (!context) throw new Error("useUploads must be used inside UploadProvider");
  return context;
}
