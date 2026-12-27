import { useEffect, useState } from "react";
import type { Bot } from "@daimon/core";
import { IconArchive, IconArrowBackUp, IconPencil, IconTrash, IconX } from "@tabler/icons-react-native";

import { botMenuKeys, type BotMenuKey } from "../bots/botMenu";
import { useBots } from "../bots/BotsProvider";
import { ICON_STROKE } from "../theme";
import { ActionSheet, type SheetAction } from "./ActionSheet";

/**
 * Los tres puntos de un bot, iguales en su charla y en la lista: editar (abre su ficha), archivar o
 * restaurar, y eliminar para siempre, que pregunta antes. `bot` en `null` la deja cerrada.
 */
export function BotMenu({
  bot,
  onClose,
  onEdit,
  onDeleted,
}: {
  bot: Bot | null;
  onClose: () => void;
  /** Sólo donde hay ficha que abrir (la charla del bot). */
  onEdit?: () => void;
  /** Después de eliminarlo: su charla ya no existe. */
  onDeleted?: () => void;
}) {
  const bots = useBots();
  const [confirming, setConfirming] = useState(false);
  // Cada vez que se abre para otro bot (o se vuelve a abrir), arranca sin la pregunta.
  useEffect(() => setConfirming(false), [bot?.id]);

  const close = () => {
    setConfirming(false);
    onClose();
  };

  const build: Record<BotMenuKey, (bot: Bot) => SheetAction> = {
    edit: () => ({
      key: "edit",
      label: "Editar",
      icon: (color) => <IconPencil size={19} color={color} strokeWidth={ICON_STROKE} />,
      onPress: () => {
        close();
        onEdit?.();
      },
    }),
    archive: (target) => ({
      key: "archive",
      label: "Archivar",
      help: "Deja de trabajar y sale de la lista. Se restaura desde Ajustes.",
      icon: (color) => <IconArchive size={19} color={color} strokeWidth={ICON_STROKE} />,
      onPress: () => {
        close();
        void bots.archive(target.id);
      },
    }),
    restore: (target) => ({
      key: "restore",
      label: "Restaurar",
      icon: (color) => <IconArrowBackUp size={19} color={color} strokeWidth={ICON_STROKE} />,
      onPress: () => {
        close();
        void bots.restore(target.id);
      },
    }),
    delete: () => ({
      key: "delete",
      label: "Eliminar",
      danger: true,
      icon: (color) => <IconTrash size={19} color={color} strokeWidth={ICON_STROKE} />,
      onPress: () => setConfirming(true),
    }),
    "confirm-delete": (target) => ({
      key: "confirm-delete",
      label: "Eliminar para siempre",
      help: "Se borran su charla, lo programado, su bóveda y su computadora con sus archivos. No tiene vuelta atrás.",
      danger: true,
      icon: (color) => <IconTrash size={19} color={color} strokeWidth={ICON_STROKE} />,
      onPress: () => {
        close();
        void bots.remove(target.id).then((deleted) => deleted && onDeleted?.());
      },
    }),
    cancel: () => ({
      key: "cancel",
      label: "No, dejarlo",
      icon: (color) => <IconX size={19} color={color} strokeWidth={ICON_STROKE} />,
      onPress: () => setConfirming(false),
    }),
  };

  const actions = bot ? botMenuKeys({ archived: Boolean(bot.archived), canEdit: Boolean(onEdit), confirming }).map((key) => build[key](bot)) : [];
  const title = bot ? (confirming ? `¿Eliminar a ${bot.name}?` : bot.name) : null;
  return <ActionSheet title={title} actions={actions} onClose={close} />;
}
