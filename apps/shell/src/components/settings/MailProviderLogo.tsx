import { IconMail } from '@tabler/icons-react';
import { MAIL_LETTERS, MAIL_LOGOS, mailBrandOf, type BrandLogo, type MailBrand } from '@daimon/core';

/**
 * Gmail y Outlook con su logo oficial a color: simple-icons sólo trae siluetas de un
 * color, y Outlook ni eso. Los archivos son los de Wikimedia Commons (public/mail/).
 */
const OFFICIAL: Partial<Record<MailBrand, string>> = {
  gmail: '/mail/gmail.svg',
  outlook: '/mail/outlook.svg',
};

/** El logo del proveedor de una cuenta de correo, al lado de la dirección. Decorativo: la dirección ya dice cuál es. */
export function MailProviderLogo({
  email,
  provider,
  size = 16,
}: {
  email: string;
  provider?: string | null;
  size?: number;
}) {
  const brand = mailBrandOf(email, provider);
  const official = brand ? OFFICIAL[brand] : undefined;
  if (brand && official) {
    return <img data-mail-logo={brand} src={official} alt="" width={size} height={size} className="shrink-0 object-contain" />;
  }
  const icon = brand ? (MAIL_LOGOS as Partial<Record<MailBrand, BrandLogo>>)[brand] : undefined;
  if (brand && icon) {
    return (
      <svg data-mail-logo={brand} aria-hidden viewBox="0 0 24 24" width={size} height={size} fill={icon.color} className="shrink-0">
        <path d={icon.path} />
      </svg>
    );
  }
  const letter = brand ? MAIL_LETTERS[brand] : undefined;
  if (brand && letter) {
    return (
      <svg data-mail-logo={brand} aria-hidden viewBox="0 0 24 24" width={size} height={size} className="shrink-0">
        <rect width="24" height="24" rx="5" fill={letter.color} />
        <text
          x="12"
          y="17"
          textAnchor="middle"
          fontSize={letter.text.length > 1 ? 12 : 15}
          fontWeight="700"
          fill="#fff"
          fontFamily="sans-serif"
        >
          {letter.text}
        </text>
      </svg>
    );
  }
  return (
    <span data-mail-logo="otro" className="inline-flex shrink-0 text-ink-soft">
      <IconMail aria-hidden size={size} />
    </span>
  );
}
