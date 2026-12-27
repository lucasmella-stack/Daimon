import { Fragment } from "react";
import {
  IconCpu,
  IconDeviceDesktop,
  IconGauge,
  IconGitBranch,
  IconTrash,
} from "@tabler/icons-react";

import type {
  DaimonSettings,
  ProposalTypeId,
} from "../../app/settingsTypes";
import { Row } from "../ui/panel";
import { Switch } from "../ui/Switch";

const PROPOSAL_TYPE_META: Array<{
  id: ProposalTypeId;
  label: string;
  description: string;
  icon: React.ReactNode;
  /** Whether this kind has a real, runnable action (so the execute toggle shows). */
  executable: boolean;
}> = [
  { id: "cleanup", label: "Archivos basura", description: "Temporales viejos que ocupan disco", icon: <IconTrash size={16} />, executable: true },
  { id: "repos", label: "Repos y código", description: "Cambios sin commitear, bugs, tests", icon: <IconGitBranch size={16} />, executable: false },
  { id: "system", label: "Salud del sistema", description: "Disco lleno, recursos del equipo", icon: <IconDeviceDesktop size={16} />, executable: false },
  { id: "drivers", label: "Drivers", description: "Controladores de terceros a revisar", icon: <IconCpu size={16} />, executable: false },
  { id: "pc", label: "Optimizar la PC", description: "Avisos del traje: un motor caído o lento, o que conviene la nube", icon: <IconGauge size={16} />, executable: true },
];

/** El escaneo de drivers sólo existe en Windows: en otro sistema el interruptor no hacía nada (22/11). */
const ON_WINDOWS = typeof navigator !== "undefined" && navigator.platform.startsWith("Win");

/**
 * «Notificaciones» (16/12, antes «Tipos de propuestas»): de qué te avisa Daimon en la campanita y
 * el monitorcito, y qué puede hacer con tu sí. Sin grupo propio: vive en el paso «Proactividad» de
 * Ajustes, con el modo proactivo prendido.
 */
export function ProposalTypesSection({
  settings,
  onUpdateSettings,
}: {
  settings: DaimonSettings;
  onUpdateSettings: (s: DaimonSettings) => void;
}) {
  return (
    <>
      <Row
        title="Notificaciones"
        help="De qué te avisa Daimon arriba a la derecha y en el monitorcito. Salen de un escaneo real de tu equipo, no inventadas; cada aviso trae lo que se puede hacer."
      />
      {PROPOSAL_TYPE_META.filter((meta) => meta.id !== "drivers" || ON_WINDOWS).map((meta) => {
        const config = settings.proposalTypes[meta.id];
        const patch = (enabled: boolean, canExecute: boolean) =>
          onUpdateSettings({
            ...settings,
            proposalTypes: { ...settings.proposalTypes, [meta.id]: { enabled, canExecute } },
          });
        return (
          <Fragment key={meta.id}>
            <Row
              title={
                <span className="flex min-w-0 items-center gap-2">
                  <span className="shrink-0 text-ink-muted">{meta.icon}</span>
                  <span className="min-w-0">{meta.label}</span>
                </span>
              }
              help={meta.description}
              helpLabel={meta.label}
            >
              <Switch
                checked={config.enabled}
                onChange={() => patch(!config.enabled, config.canExecute)}
                aria-label={`Escanear ${meta.label}`}
              />
            </Row>
            {meta.executable && config.enabled && (
              <Row
                title={`Ejecutar ${meta.label}`}
                help="Permitir que Daimon ejecute la acción (siempre tras tu confirmación)."
              >
                <Switch
                  checked={config.canExecute}
                  onChange={() => patch(config.enabled, !config.canExecute)}
                  aria-label={`Permitir ejecutar ${meta.label}`}
                />
              </Row>
            )}
          </Fragment>
        );
      })}
    </>
  );
}
