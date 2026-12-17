export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <g transform="rotate(-24 16 16)">
        <rect x="3" y="12.5" width="26" height="7" rx="3.5" fill="var(--accent)" />
        <circle cx="12" cy="16" r="1.5" fill="var(--bg)" />
        <circle cx="17" cy="16" r="1.5" fill="var(--bg)" />
        <circle cx="22" cy="16" r="1.5" fill="var(--bg)" />
      </g>
    </svg>
  );
}
