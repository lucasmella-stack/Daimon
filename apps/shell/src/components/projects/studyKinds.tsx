import type { ReactNode } from "react";
import { IconFileText, IconListTree, IconQuestionMark } from "@tabler/icons-react";

import type { StudyKind } from "../../app/projectsApi";

export const KIND_LABEL: Record<StudyKind, string> = { summary: "Resumen", outline: "Esquema", quiz: "Cuestionario" };
export const KIND_ICON: Record<StudyKind, ReactNode> = {
  summary: <IconFileText size={16} />,
  outline: <IconListTree size={16} />,
  quiz: <IconQuestionMark size={16} />,
};
