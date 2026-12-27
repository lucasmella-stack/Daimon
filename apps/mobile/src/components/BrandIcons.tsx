import {
  CONNECTOR_INITIALS,
  CONNECTOR_LOGOS,
  D_CONTROL_LOGO,
  MAIL_LETTERS,
  MAIL_LOGOS,
  mailBrandOf,
  type BrandLogo,
  type ConnectorId,
  type MailBrand,
} from "@daimon/core";
import { IconBrandAws, IconMail, IconPlug } from "@tabler/icons-react-native";
import { Image } from "expo-image";
import Svg, { Circle, Path, Rect, Text as SvgText } from "react-native-svg";

import { colors, ICON_STROKE } from "../theme";

const OFFICIAL_MAIL: Partial<Record<MailBrand, number>> = {
  gmail: require("../../../shell/public/mail/gmail.svg"),
  outlook: require("../../../shell/public/mail/outlook.svg"),
};

function Logo({ logo, size }: { logo: BrandLogo; size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Path d={logo.path} fill={logo.color ?? colors.ink} />
    </Svg>
  );
}

function Letter({ text, color }: { text: string; color: string }) {
  return (
    <SvgText x={12} y={16.5} textAnchor="middle" fontSize={text.length > 1 ? 12 : 13} fontWeight="700" fill={color}>
      {text}
    </SvgText>
  );
}

/**
 * El logo de un servicio, el mismo que en Cerebro → Conexiones del escritorio.
 * `youtube--abc` es otra cuenta de YouTube y lleva el mismo; uno agregado por dirección, el enchufe.
 */
export function ConnectorIcon({ id, size = 18 }: { id: string; size?: number }) {
  const base = (id.split("--")[0] ?? id) as ConnectorId;
  const logo = CONNECTOR_LOGOS[base];
  if (logo) return <Logo logo={logo} size={size} />;
  if (base === "aws" || base === "aws-docs") return <IconBrandAws size={size + 2} color="#FF9900" strokeWidth={ICON_STROKE} />;
  if (base === "d-control")
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Path d={D_CONTROL_LOGO} fill={colors.ink} fillRule="evenodd" clipRule="evenodd" />
      </Svg>
    );
  if (base === "canva")
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Circle cx={12} cy={12} r={12} fill="#00C4CC" />
        <Letter text="C" color="#fff" />
      </Svg>
    );
  const initial = CONNECTOR_INITIALS[base];
  if (initial)
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Circle cx={12} cy={12} r={11} fill="none" stroke={colors.inkSoft} strokeWidth={1.5} />
        <Letter text={initial} color={colors.inkSoft} />
      </Svg>
    );
  return <IconPlug size={size} color={colors.inkMuted} strokeWidth={ICON_STROKE} />;
}

/** El logo del proveedor de una cuenta de correo, como `MailProviderLogo` del escritorio. */
export function MailLogo({ email, provider, size = 18 }: { email: string; provider?: string | null; size?: number }) {
  const brand = mailBrandOf(email, provider);
  const official = brand ? OFFICIAL_MAIL[brand] : undefined;
  if (official) return <Image source={official} style={{ width: size, height: size }} contentFit="contain" />;
  const logo = brand ? (MAIL_LOGOS as Partial<Record<MailBrand, BrandLogo>>)[brand] : undefined;
  if (logo) return <Logo logo={logo} size={size} />;
  const letter = brand ? MAIL_LETTERS[brand] : undefined;
  if (letter)
    return (
      <Svg width={size} height={size} viewBox="0 0 24 24">
        <Rect width={24} height={24} rx={5} fill={letter.color} />
        <Letter text={letter.text} color="#fff" />
      </Svg>
    );
  return <IconMail size={size} color={colors.inkSoft} strokeWidth={ICON_STROKE} />;
}
