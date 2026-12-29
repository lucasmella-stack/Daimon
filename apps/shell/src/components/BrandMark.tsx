import { useEyeStyleSetting, useShellColorSetting } from '../hooks/useEyeStyleSetting';
import { shellLogoSrc } from './avatar/shells';

/**
 * El logo: el monitor de daimon de frente con la carcasa y los ojos elegidos
 * (salen del mismo render que el ícono de la app, `tools/avatar-render/build_icon.py`).
 * Es una imagen fija a propósito: una mascota animada en la barra obligaba a
 * WebKitGTK a repintar todo el tiempo, y un logo de 36 px no necesita parpadear.
 */
export function BrandMark({ className = '', alt = '' }: { className?: string; alt?: string }) {
  const eyeStyle = useEyeStyleSetting();
  const shellColor = useShellColorSetting();
  return (
    <span data-brand-mark="" className={`block aspect-square ${className}`}>
      <img src={shellLogoSrc(shellColor, eyeStyle)} alt={alt} className="h-full w-full object-contain" />
    </span>
  );
}
