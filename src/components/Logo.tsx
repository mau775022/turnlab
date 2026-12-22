export function Logo({ size = 38 }: { size?: number }) {
  return (
    <span className="logo-mark" style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 44 44" fill="none">
        <path
          d="M22 3.5 38 12.6v18.8L22 40.5 6 31.4V12.6L22 3.5Z"
          fill="rgba(8,11,17,0.65)"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path d="M22 3.5 38 12.6 22 21.7 6 12.6 22 3.5Z" fill="var(--accent)" />
        <path d="M6 12.6l16 9.1 16-9.1M22 21.7v18.8" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M11.2 16.6v7.2l4.2 2.4v-7.2l-4.2-2.4ZM32.8 16.6v7.2L28.6 26.2v-7.2l4.2-2.4Z" fill="var(--accent)" fillOpacity="0.55" />
        <path d="M22 25.4v6.4" stroke="var(--accent)" strokeWidth="2.4" strokeLinecap="round" />
        <circle cx="22" cy="35.4" r="2.1" fill="var(--accent)" />
      </svg>
    </span>
  );
}
