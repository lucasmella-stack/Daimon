export type BotMenuKey = "edit" | "archive" | "restore" | "delete" | "confirm-delete" | "cancel";

/**
 * Qué se ofrece en los tres puntos de un bot, como en el costado del escritorio: archivar o
 * restaurar según cómo esté, y eliminar, que antes de borrar pregunta. Editar abre su ficha, y sólo
 * está donde hay ficha que abrir (su charla) y el bot no está archivado.
 */
export function botMenuKeys({ archived, canEdit, confirming }: { archived: boolean; canEdit: boolean; confirming: boolean }): BotMenuKey[] {
  if (confirming) return ["confirm-delete", "cancel"];
  const keys: BotMenuKey[] = [];
  if (canEdit && !archived) keys.push("edit");
  keys.push(archived ? "restore" : "archive", "delete");
  return keys;
}
