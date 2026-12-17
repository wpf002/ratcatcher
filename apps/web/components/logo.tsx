export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="var(--accent)" />
      <g transform="rotate(-30 16 16)">
        <rect x="5" y="13.5" width="22" height="5" rx="2.5" fill="var(--accent-fg)" />
        <circle cx="12" cy="16" r="1.1" fill="var(--accent)" />
        <circle cx="16" cy="16" r="1.1" fill="var(--accent)" />
        <circle cx="20" cy="16" r="1.1" fill="var(--accent)" />
      </g>
    </svg>
  );
}
