interface EnterIconProps {
  size?: number;
  className?: string;
}

/**
 * La tecla Enter del master retro-futurista (`retro-futurist/arrow-enter.svg`),
 * vectorizada acá para que tome el color del tema con `currentColor` — un
 * `<img>` no se puede recolorear y quedaría negro sobre fondo negro.
 *
 * El trazo original viene en un lienzo de 232x171 con el eje Y invertido; el
 * `viewBox` y la transformación se conservan tal cual salieron del master para
 * no redibujar la curva a mano.
 */
export function EnterIcon({ size = 18, className }: EnterIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={(size * 171) / 232}
      viewBox="0 0 232 171"
      fill="currentColor"
      className={className}
      aria-hidden
    >
      <g transform="translate(0,171) scale(0.1,-0.1)">
        <path
          d="M475 1090 l-250 -250 253 -252 252 -253 76 76 77 77 -118 116 c-65
64 -115 120 -111 123 4 4 307 7 674 8 367 0 673 4 680 8 9 6 12 76 12 293 l0
284 -110 0 -110 0 0 -185 0 -185 -575 0 c-316 0 -575 3 -575 8 0 4 52 59 115
122 l115 115 -72 72 c-40 40 -75 73 -78 73 -3 0 -118 -113 -255 -250z"
        />
      </g>
    </svg>
  );
}
