import { IconHeartHandshake } from "@tabler/icons-react";

import { EYE_STYLE_LABELS } from "../avatar/eyes";
import { useEyeStyleSetting } from "../../hooks/useEyeStyleSetting";
import { NavItem } from "./SidebarPrimitives";

/**
 * Sacar a Daimon de la app: sale a la pantallita flotante con sus dos botones y queda
 * acompañándote. Lleva el nombre del personaje elegido, en el color de sus ojos.
 * Antes de sacarlo, un modal pregunta cómo contesta y con qué ve (CompanionStartModal).
 */
export function CompanionNavItem({
  active,
  collapsed,
  onClick,
}: {
  active: boolean;
  collapsed: boolean;
  onClick: () => void;
}) {
  const name = EYE_STYLE_LABELS[useEyeStyleSetting()];
  return (
    <NavItem
      collapsed={collapsed}
      active={active}
      icon={<IconHeartHandshake size={18} stroke={1.75} />}
      label={`${name} acompañante`}
      labelNode={
        <>
          <span data-companion-name className="companion-name font-medium">{name}</span> acompañante
        </>
      }
      onClick={onClick}
    />
  );
}
