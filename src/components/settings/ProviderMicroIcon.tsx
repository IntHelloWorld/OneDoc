import type { ReactNode } from "react";

export interface ProviderMicroIconProps {
  providerId: string;
  active?: boolean;
  className?: string;
}

function renderProviderGlyph(id: string): ReactNode {
  if (id === "anthropic") {
    return (
      <>
        <path d="M12 4L4.5 19.5h3.2l1.6-3.6h5.4l1.6 3.6h3.2L12 4Z" />
        <path d="M10.2 13l1.8-4 1.8 4h-3.6Z" />
      </>
    );
  }
  if (
    id === "openai" ||
    id === "openai-codex" ||
    id === "azure-openai-responses"
  ) {
    return (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <path d="M12 3.5v8.5l7.2 4.2" />
        <path d="M12 12L4.8 16.2" />
      </>
    );
  }
  if (id.startsWith("google")) {
    return (
      <path d="M12 2.5L14.4 9.6L21.5 12L14.4 14.4L12 21.5L9.6 14.4L2.5 12L9.6 9.6L12 2.5Z" />
    );
  }
  if (id === "deepseek") {
    return (
      <>
        <circle cx="12" cy="12" r="8" />
        <path d="M7.5 12c2.1-3 6.9-3 9 0-2.1 3-6.9 3-9 0Z" />
      </>
    );
  }
  if (id === "openrouter") {
    return (
      <>
        <circle cx="6" cy="12" r="2.2" />
        <circle cx="18" cy="7" r="2.2" />
        <circle cx="18" cy="17" r="2.2" />
        <path d="M8.1 11.1L15.9 7.9" />
        <path d="M8.1 12.9L15.9 16.1" />
      </>
    );
  }
  if (id === "groq") {
    return <polygon points="13 2.5 4 13.5 11.8 13.5 11 21.5 20 10.5 12.2 10.5 13 2.5" />;
  }
  if (id === "github-copilot") {
    return (
      <>
        <rect x="4" y="7.5" width="16" height="9" rx="4.5" />
        <path d="M9.5 11.5v1.5" />
        <path d="M14.5 11.5v1.5" />
      </>
    );
  }
  if (id.startsWith("moonshot") || id.startsWith("kimi")) {
    return <path d="M17.5 14.8A7 7 0 0 1 9.2 6.5a7.5 7.5 0 1 0 8.3 8.3Z" />;
  }
  if (id.startsWith("qwen")) {
    return (
      <>
        <polygon points="12 3 19.5 7.5 19.5 16.5 12 21 4.5 16.5 4.5 7.5" />
        <circle cx="12" cy="12" r="2.5" />
      </>
    );
  }
  if (id.startsWith("zai") || id.startsWith("zhipu")) {
    return (
      <>
        <path d="M6 6.5h12L6 17.5h12" />
      </>
    );
  }
  if (id.startsWith("minimax")) {
    return (
      <>
        <path d="M4.5 15.5c2-6 4.5-6 6.5 0s4.5 6 8.5-7" />
      </>
    );
  }
  if (id.startsWith("mistral")) {
    return (
      <>
        <path d="M5 17V7l4.5 4.5L14 7l5 10" />
        <path d="M4 17h3.5" />
        <path d="M16.5 17H20" />
      </>
    );
  }
  if (id === "xai") {
    return (
      <>
        <path d="M5.5 5.5l13 13" />
        <path d="M18.5 5.5l-13 13" />
      </>
    );
  }
  return (
    <>
      <rect x="4.5" y="4.5" width="15" height="15" rx="4" />
      <circle cx="12" cy="12" r="2.2" />
    </>
  );
}

/**
 * Minimalist monochrome 1.5px geometric micro-icon for AI provider cards.
 * Pure presentational SVG with zero external assets or store dependencies.
 */
export function ProviderMicroIcon({
  providerId,
  active = false,
  className = "",
}: ProviderMicroIconProps) {
  const id = providerId.trim().toLowerCase();
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke={active ? "#2563EB" : "#64748B"}
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`shrink-0 transition-colors duration-150 ${className}`}
    >
      {renderProviderGlyph(id)}
    </svg>
  );
}
