/** Crash-test dummy quadrant marker: the target sticker on a test vehicle. */
export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="#0E0F12" stroke="#FFD60A" strokeWidth="2" />
      <path d="M12 3a9 9 0 0 1 9 9h-9z" fill="#FFD60A" />
      <path d="M12 21a9 9 0 0 1-9-9h9z" fill="#FFD60A" />
    </svg>
  );
}
