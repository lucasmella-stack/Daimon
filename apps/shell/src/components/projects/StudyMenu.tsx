import { useRef, useState } from "react";
import { IconPlus } from "@tabler/icons-react";

import type { ProjectSource, StudyKind } from "../../app/projectsApi";
import { Menu, MenuTrigger, type MenuItem } from "../ui/Menu";
import { Popover } from "../ui/Popover";
import { KIND_ICON, KIND_LABEL } from "./studyKinds";

/**
 * El `+` del cuadro, como el del chat: qué armar y de qué documento. Lo elegido lleva ✓ y se lee en el
 * texto de ayuda del cuadro, así que no hace falta otra fila que lo repita.
 */
export function StudyMenu({
  kind,
  onKind,
  sources,
  sourceId,
  onSource,
}: {
  kind: StudyKind;
  onKind: (kind: StudyKind) => void;
  sources: ProjectSource[];
  sourceId: string;
  onSource: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const items: MenuItem[] = [
    ...(Object.keys(KIND_LABEL) as StudyKind[]).map((value, index) => ({
      id: `kind-${value}`,
      label: KIND_LABEL[value],
      icon: KIND_ICON[value],
      checked: value === kind,
      section: index === 0 ? "Qué armar" : undefined,
      onSelect: () => onKind(value),
    })),
    ...sources.map((source, index) => ({
      id: `source-${source.id}`,
      label: source.original_name,
      checked: source.id === sourceId,
      section: index === 0 ? "Documento" : undefined,
      onSelect: () => onSource(source.id),
    })),
  ];

  return (
    <span ref={anchorRef} className="relative inline-flex">
      <MenuTrigger
        label="Qué armar y de qué documento"
        title="Qué armar y de qué documento"
        open={open}
        morphIcon
        onClick={() => setOpen((prev) => !prev)}
      >
        <IconPlus size={19} stroke={1.75} />
      </MenuTrigger>
      <Popover open={open} onOpenChange={setOpen} anchorRef={anchorRef} placement="top-start">
        <Menu items={items} aria-label="Qué armar y de qué documento" onClose={() => setOpen(false)} />
      </Popover>
    </span>
  );
}
