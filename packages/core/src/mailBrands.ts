/** Las marcas de correo que se reconocen; `null` es "otra" (va un sobre). */
export type MailBrand =
  | "gmail"
  | "outlook"
  | "icloud"
  | "yahoo"
  | "aol"
  | "fastmail"
  | "zoho"
  | "gmx"
  | "proton"
  | "tuta";

/** Por dominio. Las marcas con muchos países van con su raíz (hotmail.com.ar, yahoo.es…). */
const BY_DOMAIN: [RegExp, MailBrand][] = [
  [/^(gmail|googlemail)\.com$/, "gmail"],
  [/^(outlook|hotmail|live|msn)\.[a-z.]+$/, "outlook"],
  [/^(icloud|me|mac)\.com$/, "icloud"],
  [/^(yahoo\.[a-z.]+|ymail\.com|rocketmail\.com)$/, "yahoo"],
  [/^aol\.[a-z.]+$/, "aol"],
  [/^fastmail\.(com|fm)$/, "fastmail"],
  [/^(zoho|zohomail)\.[a-z.]+$/, "zoho"],
  [/^gmx\.[a-z.]+$/, "gmx"],
  [/^(proton\.me|protonmail\.(com|ch)|pm\.me)$/, "proton"],
  [/^(tuta\.(com|io)|tutanota\.(com|de)|tutamail\.com|keemail\.me)$/, "tuta"],
];

/** El nombre de la marca, para la cajita de una cuenta conectada. */
const NAMES: Record<MailBrand, string> = {
  gmail: "Gmail",
  outlook: "Outlook",
  icloud: "iCloud",
  yahoo: "Yahoo",
  aol: "AOL",
  fastmail: "Fastmail",
  zoho: "Zoho",
  gmx: "GMX",
  proton: "Proton",
  tuta: "Tuta",
};

export function mailBrandName(email: string, provider?: string | null): string {
  const brand = mailBrandOf(email, provider);
  return brand ? NAMES[brand] : "Correo";
}

const BRANDS = new Set<string>(BY_DOMAIN.map(([, brand]) => brand));

/** La marca de una cuenta: el proveedor que guardó el host si es una conocida; si no, el dominio. */
export function mailBrandOf(email: string, provider?: string | null): MailBrand | null {
  if (provider && BRANDS.has(provider)) return provider as MailBrand;
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  return BY_DOMAIN.find(([pattern]) => pattern.test(domain))?.[1] ?? null;
}

/**
 * Yahoo, AOL y Fastmail no están en simple-icons (los retiraron a pedido de las marcas):
 * su letra sobre un cuadrado del color oficial, como Canva en Conexiones.
 */
export const MAIL_LETTERS: Partial<Record<MailBrand, { text: string; color: string }>> = {
  yahoo: { text: "Y!", color: "#6001D2" },
  aol: { text: "a", color: "#3399FF" },
  fastmail: { text: "F", color: "#0067B9" },
};
