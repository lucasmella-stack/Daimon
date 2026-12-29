import { IconPlug } from "@tabler/icons-react";

import type { ProviderInfo } from "../../app/providers/catalog";

/**
 * El logo de un proveedor a su color original. Los de un solo tono (OpenAI,
 * OpenRouter…) son así por marca: se pintan con el color del texto usando el
 * SVG como máscara, para que se vean en los temas claros y en los oscuros. El blanco
 * (Kimi) trae otro archivo para los claros.
 */
export function ProviderLogo({ provider, size = 24 }: { provider: ProviderInfo; size?: number }) {
  if (!provider.logo) {
    return <IconPlug data-provider-logo={provider.id} size={size} stroke={1.5} className="shrink-0 text-ink-muted" aria-hidden />;
  }
  const src = `/providers/${provider.logo}`;
  if (provider.mono) {
    return (
      <span
        data-provider-logo={provider.id}
        aria-hidden
        className="shrink-0 bg-ink"
        style={{
          width: size,
          height: size,
          WebkitMask: `url(${src}) center / contain no-repeat`,
          mask: `url(${src}) center / contain no-repeat`,
        }}
      />
    );
  }
  const image = (file: string, className: string) => (
    <img data-provider-logo={provider.id} src={`/providers/${file}`} alt="" width={size} height={size} className={className} />
  );
  if (!provider.logoOnLight) return image(provider.logo, "shrink-0");
  return (
    <>
      {image(provider.logoOnLight, "shrink-0 dark:hidden")}
      {image(provider.logo, "hidden shrink-0 dark:block")}
    </>
  );
}
