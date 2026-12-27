import { DEFAULT_EYE_STYLE, isEyeStyleId } from "../avatar/eyes";
import { DEFAULT_SHELL_COLOR, isShellColorId, shellLogoSrc } from "../avatar/shells";

/**
 * La cara de un bot: el monitor de frente con SU carcasa y SUS ojos.
 *
 * Es una imagen fija, como el logo de la barra: una lista de monitores animados
 * obligaría a WebKitGTK a repintar todo el tiempo. Si el host manda un id que
 * este shell no sabe dibujar (un host más nuevo), cae al aspecto por defecto en
 * vez de mostrar una imagen rota.
 */
export function BotAvatar({
  eyeStyle,
  shellColor,
  size = 20,
  className = "",
}: {
  eyeStyle: string;
  shellColor: string;
  size?: number;
  className?: string;
}) {
  const eyes = isEyeStyleId(eyeStyle) ? eyeStyle : DEFAULT_EYE_STYLE;
  const shell = isShellColorId(shellColor) ? shellColor : DEFAULT_SHELL_COLOR;
  return (
    <img
      data-bot-avatar=""
      src={shellLogoSrc(shell, eyes)}
      alt=""
      width={size}
      height={size}
      style={{ width: size, height: size }}
      className={`shrink-0 object-contain ${className}`}
    />
  );
}
