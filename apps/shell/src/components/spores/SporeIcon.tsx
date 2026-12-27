import { IconVirus, IconTerminal2 } from "@tabler/icons-react";

/**
 * Per-domain brand icon for a spore. Tech domains render their logo (Simple
 * Icons SVG served from /spore-icons, masked so it picks up the brand color);
 * in-house domains fall back to the same virus glyph the Spores tab uses.
 */

// domain -> brand color for the masked logo. Dark-theme friendly tints.
const BRAND_COLOR: Record<string, string> = {
  uv: "#DE5FE6",
  polars: "#3B82F6",
  bun: "#FBF0DF",
  git: "#F05032",
  docker: "#2496ED",
  pnpm: "#F69220",
  typescript: "#3178C6",
  vitest: "#6E9F18",
  react: "#61DAFB",
  pytest: "#0A9EDC",
  playwright: "#2EAD33",
  huggingface: "#FFD21E",
  github: "#E5E7EB",
  tailwind: "#38BDF8",
  fastapi: "#05998B",
  pydantic: "#E92063",
};

/** Normalize a raw spore name/label to a manifest domain key. */
export function resolveSporeDomain(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[_-]?qwen.*$/, "") // strip the "_qwen15b" model suffix
    .replace(/[_-]?\d+\.?\d*b$/, "");
}

interface SporeIconProps {
  /** A spore name, domain_label, or manifest domain — normalized internally. */
  domain: string;
  size?: number;
  className?: string;
}

export function SporeIcon({ domain, size = 16, className = "" }: SporeIconProps) {
  const key = resolveSporeDomain(domain);
  const brand = BRAND_COLOR[key];

  if (brand) {
    return (
      <span
        aria-hidden
        className={`inline-block shrink-0 ${className}`}
        style={{
          width: size,
          height: size,
          backgroundColor: brand,
          maskImage: `url(/spore-icons/${key}.svg)`,
          WebkitMaskImage: `url(/spore-icons/${key}.svg)`,
          maskRepeat: "no-repeat",
          WebkitMaskRepeat: "no-repeat",
          maskPosition: "center",
          WebkitMaskPosition: "center",
          maskSize: "contain",
          WebkitMaskSize: "contain",
        }}
      />
    );
  }

  if (key === "ssh") {
    return <IconTerminal2 size={size} className={`shrink-0 text-sky-300 ${className}`} />;
  }

  // In-house domains (and anything unmapped): the Spores-tab virus glyph.
  return <IconVirus size={size} className={`shrink-0 text-fuchsia-400 ${className}`} />;
}
