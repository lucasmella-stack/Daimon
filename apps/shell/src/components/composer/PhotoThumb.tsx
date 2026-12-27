import { IconX } from "@tabler/icons-react";

/**
 * La foto adjunta, arriba del texto del input, como en Claude: tocarla abre el editor
 * para marcarla y la cruz la saca. Sin `onEdit` (la charla de un bot) es sólo la miniatura.
 */
export function PhotoThumb({ src, onEdit, onRemove }: { src: string; onEdit?: () => void; onRemove: () => void }) {
  const image = <img src={src} alt="Foto adjunta" className="block h-16 w-auto max-w-32 object-cover" />;
  return (
    <div className="relative inline-block">
      {onEdit ? (
        <button
          type="button"
          onClick={onEdit}
          aria-label="Marcar la foto"
          title="Marcar la foto"
          className="block overflow-hidden rounded-lg border border-edge transition hover:border-ink-faint"
        >
          {image}
        </button>
      ) : (
        <span className="block overflow-hidden rounded-lg border border-edge">{image}</span>
      )}
      <button
        type="button"
        onClick={onRemove}
        aria-label="Quitar la foto"
        title="Quitar la foto"
        className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-edge bg-surface-raised text-ink-muted transition hover:text-ink"
      >
        <IconX size={12} />
      </button>
    </div>
  );
}
