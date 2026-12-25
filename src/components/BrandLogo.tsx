import { useState } from 'react';
import { Zap } from 'lucide-react';

/**
 * Replace this path with your direct image URL (for example https://i.ibb.co/XXXX/ipay-logo.png)
 * to swap the logo everywhere across Login, User Dashboard, and Admin Panel.
 */
export const BRAND_LOGO_URL = '/ipay-logo.jpg';

interface BrandLogoProps {
  /** 'horizontal' shows text beside the icon; 'vertical' shows text centered below the icon */
  layout?: 'horizontal' | 'vertical';
  /** Controls icon box and wordmark sizing */
  size?: 'sm' | 'md' | 'lg';
  /** Optional subtitle next to or below the iPay wordmark (e.g. 'Admin') */
  subtitle?: string;
  /** Hide text wordmark and show only the framed icon */
  iconOnly?: boolean;
  /** Optional custom wordmark text override */
  label?: string;
  className?: string;
}

export function BrandLogo({
  layout = 'horizontal',
  size = 'md',
  subtitle,
  iconOnly = false,
  label = 'iPay',
  className = '',
}: BrandLogoProps) {
  const [imgFailed, setImgFailed] = useState(false);

  const boxSizeClass =
    size === 'lg'
      ? 'w-16 h-16 rounded-2xl p-1.5'
      : size === 'sm'
        ? 'w-9 h-9 rounded-xl p-1'
        : 'w-10 h-10 rounded-xl p-1';

  const textSizeClass =
    size === 'lg'
      ? 'text-3xl tracking-tight leading-none'
      : size === 'sm'
        ? 'text-lg tracking-tight leading-none'
        : 'text-xl tracking-tight leading-none';

  const fallbackIconClass = size === 'lg' ? 'w-7 h-7' : 'w-4 h-4';

  return (
    <div
      className={
        layout === 'vertical'
          ? `inline-flex flex-col items-center text-center gap-3 ${className}`
          : `inline-flex items-center gap-2.5 ${className}`
      }
    >
      <div
        className={`${boxSizeClass} bg-[#0B0D12] border border-[#D4AF37] shadow-[0_0_12px_rgba(212,175,55,0.25)] flex items-center justify-center shrink-0 overflow-hidden`}
      >
        {!imgFailed ? (
          <img
            src={BRAND_LOGO_URL}
            alt="iPay logo"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-contain rounded-lg select-none"
          />
        ) : (
          <Zap className={`${fallbackIconClass} text-[#E5C158]`} />
        )}
      </div>

      {!iconOnly && (
        <div className={layout === 'vertical' ? 'flex flex-col items-center' : 'min-w-0'}>
          <span className={`font-extrabold text-[#E5C158] ${textSizeClass} block`}>
            {label}
          </span>
          {subtitle && (
            <span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-[#F3E5AB]/70 mt-0.5 leading-none">
              {subtitle}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
