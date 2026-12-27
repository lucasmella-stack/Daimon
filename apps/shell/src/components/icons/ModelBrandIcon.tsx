import type { ModelBrand } from '../../app/models';
import { brandProvider } from '../../app/modelBrands';
import { useEyeStyleSetting, useShellColorSetting } from '../../hooks/useEyeStyleSetting';
import { EYE_STYLE_PALETTES, EYE_STYLES, GLASS_W } from '../avatar/eyes';
import { SHELL_COLORS } from '../avatar/shells';
import { ProviderLogo } from '../providers/ProviderLogo';

interface ModelBrandIconProps {
  brand: ModelBrand;
  size?: number;
  className?: string;
}

/**
 * El logo de la marca de un modelo: el mismo archivo que usan las cajitas de proveedores. Antes
 * acá había dibujos hechos a mano que no eran el logo (el de DeepSeek era un círculo con dos
 * barras) y en el desplegable parecía que los íconos no cargaban.
 */
/** El vidrio del ícono: el hueco de la pantalla, en unidades del viewBox de 24. */
const VIDRIO = { x: 4.6, y: 3.6, w: 14.8, h: 11.4, r: 2.4 };
/** Del vidrio del monitor (`GLASS_W` = 100) al del ícono, con los ojos un 20 % más grandes: a 15 px se pierden. */
const ESCALA_OJOS = (VIDRIO.w / GLASS_W) * 1.2;
const VIDRIO_NEGRO = '#141416';

/**
 * El monitor de Daimon (Daimon-O) con los colores del logo de la app: la carcasa que la persona eligió en
 * Ajustes, el vidrio negro y los ojos de su personaje con su color y su forma (los mismos datos que dibujan
 * al Daimon animado). El dibujo sigue el trazo de los logos de marca, como la ballena de DeepSeek: formas
 * llenas y planas, con la ranura del disquete y el botón calados.
 */
function DaimonMonitorIcon({ size, className }: { size: number; className?: string }) {
  const carcasa = SHELL_COLORS[useShellColorSetting()].swatch;
  const personaje = useEyeStyleSetting();
  const ojo = EYE_STYLE_PALETTES[personaje].glow;
  const centroX = VIDRIO.x + VIDRIO.w / 2;
  const centroY = VIDRIO.y + VIDRIO.h / 2;
  return (
    <svg
      data-model-brand="daimon"
      data-daimon-monitor=""
      width={size}
      height={size}
      className={className}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <path
        data-carcasa=""
        fill={carcasa}
        fillRule="evenodd"
        clipRule="evenodd"
        d={
          // la carcasa
          'M6.3 1.5H17.7A3.8 3.8 0 0 1 21.5 5.3V18.7A3.8 3.8 0 0 1 17.7 22.5H6.3A3.8 3.8 0 0 1 2.5 18.7V5.3A3.8 3.8 0 0 1 6.3 1.5Z' +
          // el hueco de la pantalla
          'M7 3.6H17A2.4 2.4 0 0 1 19.4 6V12.6A2.4 2.4 0 0 1 17 15H7A2.4 2.4 0 0 1 4.6 12.6V6A2.4 2.4 0 0 1 7 3.6Z' +
          // la ranura del disquete
          'M6.95 17.7H14.05A.75 .75 0 0 1 14.8 18.45A.75 .75 0 0 1 14.05 19.2H6.95A.75 .75 0 0 1 6.2 18.45A.75 .75 0 0 1 6.95 17.7Z' +
          // el botón
          'M16.6 18.45A1.2 1.2 0 1 0 19 18.45A1.2 1.2 0 1 0 16.6 18.45Z'
        }
      />
      <rect data-vidrio="" fill={VIDRIO_NEGRO} x={VIDRIO.x} y={VIDRIO.y} width={VIDRIO.w} height={VIDRIO.h} rx={VIDRIO.r} />
      {[EYE_STYLES[personaje].left, EYE_STYLES[personaje].right].map((e, i) => {
        const w = e.w * ESCALA_OJOS;
        const h = e.h * ESCALA_OJOS;
        const cx = centroX + e.x * ESCALA_OJOS;
        const cy = centroY + e.y * ESCALA_OJOS;
        return (
          <rect
            key={i}
            data-ojo=""
            fill={ojo}
            x={cx - w / 2}
            y={cy - h / 2}
            width={w}
            height={h}
            rx={w / 2}
            transform={e.angle ? `rotate(${e.angle} ${cx} ${cy})` : undefined}
          />
        );
      })}
    </svg>
  );
}

export function ModelBrandIcon({ brand, size = 16, className }: ModelBrandIconProps) {
  if (brand === 'daimon') return <DaimonMonitorIcon size={size} className={className} />;
  const provider = brandProvider(brand);
  if (provider) {
    return (
      <span data-model-brand={brand} className={`inline-flex ${className ?? ''}`}>
        <ProviderLogo provider={provider} size={size} />
      </span>
    );
  }
  return (
    <svg
      data-model-brand={brand}
      width={size}
      height={size}
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.5" fill="none" />
      <circle cx="12" cy="12" r="4" fill="currentColor" />
    </svg>
  );
}
