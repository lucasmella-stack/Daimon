import { D_CONTROL_LOGO } from "@daimon/core";

interface DControlIconProps {
  size?: number;
  className?: string;
}

/**
 * D-Control's mark: the gamepad CONTROL always had, filled with the details cut out, so it
 * reads at 12 px and in any theme. Same path as D-Control's own
 * apps/web/src/components/DControlIcon.tsx: change both together.
 */
export function DControlIcon({ size = 18, className }: DControlIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      fillRule="evenodd"
      clipRule="evenodd"
      className={className}
      aria-hidden
      data-dcontrol-icon=""
    >
      <path d={D_CONTROL_LOGO} />
    </svg>
  );
}
