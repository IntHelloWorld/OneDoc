import { useId } from "react";

export type AiPrismSize = "xs" | "sm" | "md" | "lg" | number;
export type AiPrismVariant = "ring" | "halo" | "plain";

const AI_PRISM_SIZE_PX: Record<Exclude<AiPrismSize, number>, number> = {
  xs: 16,
  sm: 20,
  md: 24,
  lg: 32,
};

export interface OneDocBrandLogoProps {
  size?: number;
  className?: string;
  title?: string;
  ariaLabel?: string;
}

/**
 * OneDoc Porcelain Azure brand mark: rounded-square azure-to-sky sheen badge
 * housing a crisp white geometric folded-document vector mark.
 */
export function OneDocBrandLogo({
  size = 24,
  className = "",
  title,
  ariaLabel,
}: OneDocBrandLogoProps) {
  const radius = size === 24 ? 7 : Math.max(5, Math.round(size * 0.29));
  const glyphSize = Math.max(10, Math.round(size * 0.58));

  return (
    <div
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      title={title}
      className={`inline-flex items-center justify-center shrink-0 select-none ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        background: "linear-gradient(135deg, #2563EB 0%, #38BDF8 100%)",
        boxShadow:
          "0 1px 3px rgba(37, 99, 235, 0.25), inset 0 1px 0 rgba(255, 255, 255, 0.22)",
      }}
    >
      <svg
        width={glyphSize}
        height={glyphSize}
        viewBox="0 0 24 24"
        fill="none"
        stroke="#FFFFFF"
        strokeWidth={1.85}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="8" y1="13" x2="16" y2="13" />
        <line x1="8" y1="17" x2="13" y2="17" />
      </svg>
    </div>
  );
}

export interface OneDocAiPrismIconProps {
  size?: AiPrismSize;
  variant?: AiPrismVariant;
  className?: string;
  title?: string;
  ariaLabel?: string;
}

/**
 * OneDoc AI emblem: geometric four-point optical prism inside a delicate
 * azure-to-sky translucent halo/ring (#2563EB -> #38BDF8). Zero store deps.
 */
export function OneDocAiPrismIcon({
  size = "sm",
  variant = "ring",
  className = "",
  title,
  ariaLabel,
}: OneDocAiPrismIconProps) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradId = `onedoc-prism-grad-${rawId}`;
  const haloId = `onedoc-prism-halo-${rawId}`;
  const px = typeof size === "number" ? size : AI_PRISM_SIZE_PX[size];

  return (
    <svg
      width={px}
      height={px}
      viewBox="0 0 24 24"
      fill="none"
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      className={`shrink-0 ${className}`}
    >
      {title && <title>{title}</title>}
      <defs>
        <linearGradient id={gradId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2563EB" />
          <stop offset="100%" stopColor="#38BDF8" />
        </linearGradient>
        <linearGradient id={haloId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2563EB" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.16" />
        </linearGradient>
      </defs>

      {variant === "ring" && (
        <>
          <circle cx="12" cy="12" r="10.25" fill={`url(#${haloId})`} />
          <circle
            cx="12"
            cy="12"
            r="9.75"
            stroke={`url(#${gradId})`}
            strokeWidth={1.35}
          />
          <path
            d="M12 5.4L13.8 10.2L18.6 12L13.8 13.8L12 18.6L10.2 13.8L5.4 12L10.2 10.2L12 5.4Z"
            fill={`url(#${gradId})`}
          />
          <circle cx="12" cy="12" r="1.45" fill="#FFFFFF" fillOpacity="0.92" />
        </>
      )}

      {variant === "halo" && (
        <>
          <circle
            cx="12"
            cy="12"
            r="10.5"
            fill={`url(#${haloId})`}
            stroke="#2563EB"
            strokeOpacity="0.18"
            strokeWidth={1}
          />
          <path
            d="M12 5L14 10L19 12L14 14L12 19L10 14L5 12L10 10L12 5Z"
            fill={`url(#${gradId})`}
          />
          <circle cx="12" cy="12" r="1.5" fill="#FFFFFF" fillOpacity="0.92" />
        </>
      )}

      {variant === "plain" && (
        <>
          <path
            d="M12 2.5L14.7 9.3L21.5 12L14.7 14.7L12 21.5L9.3 14.7L2.5 12L9.3 9.3L12 2.5Z"
            stroke={`url(#${gradId})`}
            strokeWidth={1.5}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle
            cx="12"
            cy="12"
            r="2.2"
            stroke="#2563EB"
            strokeWidth={1.5}
          />
        </>
      )}
    </svg>
  );
}
