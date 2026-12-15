import { cn } from '@/lib/cn';

export function LogoMark({ className, size = 24 }: { className?: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 28 28"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={cn('shrink-0', className)}
      aria-hidden="true"
    >
      <rect x="0.75" y="0.75" width="26.5" height="26.5" rx="6.25" fill="#0f141c" stroke="#2c3b52" strokeWidth="1" />
      <path d="M9 8h10.5v2.9h-7.2v2.8h5.9v2.9h-5.9v3.3h7.3V23H9V8z" fill="#eef2f8" />
      <circle cx="21.4" cy="8.9" r="2.2" fill="#6b9bff" />
      <rect x="6" y="23.8" width="16" height="1.4" rx="0.7" fill="#6b9bff" opacity="0.65" />
    </svg>
  );
}

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex select-none items-center gap-2">
      <LogoMark size={24} />
      {!compact && (
        <div className="flex items-baseline gap-1.5">
          <span className="text-[14.5px] font-semibold leading-none tracking-[-0.025em] text-ink">EasyTex</span>
          <span className="rounded-[3px] border border-line-strong px-1 py-[1px] font-mono text-[8.5px] font-medium leading-none text-faint">
            v0.1
          </span>
        </div>
      )}
    </div>
  );
}
