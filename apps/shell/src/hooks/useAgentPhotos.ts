import { useCallback, useRef, useState } from "react";

import type { AgentAttachment } from "../app/agentCommands";
import { photoSrc, readImageFile, type PhotoAttachment } from "../app/photoAttachment";
import { messageOf } from "../app/errorText";

export interface AgentPhoto {
  id: string;
  name: string;
  src: string;
}

interface Pending {
  id: string;
  name: string;
  photo: PhotoAttachment;
  /** Lo que devolvió el host al subirla; se borra si se vuelve a marcar. */
  uploadedId: string | null;
}

let nextId = 0;

/** `captura.png` marcada pasa a ser `captura.jpg`: el nombre dice lo que es. */
function nameFor(name: string, mime: string): string {
  const ext = mime === "image/jpeg" ? "jpg" : mime.split("/")[1] ?? "png";
  return `${name.replace(/\.[^.]+$/, "")}.${ext}`;
}

function toFile(item: Pending): File {
  const bytes = Uint8Array.from(atob(item.photo.base64), (char) => char.charCodeAt(0));
  return new File([bytes], item.name, { type: item.photo.mime });
}

/**
 * Las fotos del input de Código, como en Claude (28/10): esperan como miniatura, se
 * pueden marcar y se suben al host recién al mandar (una sola vez aunque se reintente).
 */
export function useAgentPhotos(upload: (file: File) => Promise<AgentAttachment>) {
  const [pending, setPending] = useState<Pending[]>([]);
  // `uploadAll` corre entre renders: lee y anota lo subido sin esperar a React.
  const latest = useRef(pending);
  latest.current = pending;
  const update = (next: Pending[]) => {
    latest.current = next;
    setPending(next);
  };

  /** Una foto que ya está en memoria (la captura del Navegador). Devuelve su id. */
  const addPhoto = useCallback((photo: PhotoAttachment, name: string): string => {
    const id = `foto-${++nextId}`;
    update([...latest.current, { id, name, photo, uploadedId: null }]);
    return id;
  }, []);

  const add = useCallback(async (file: File): Promise<boolean> => {
    const photo = await readImageFile(file);
    if (!photo) return false;
    addPhoto(photo, file.name);
    return true;
  }, [addPhoto]);

  const replace = useCallback((id: string, photo: PhotoAttachment) => {
    update(
      latest.current.map((item) =>
        item.id === id ? { ...item, photo, name: nameFor(item.name, photo.mime), uploadedId: null } : item,
      ),
    );
  }, []);

  const remove = useCallback((id: string) => update(latest.current.filter((item) => item.id !== id)), []);
  const clear = useCallback(() => update([]), []);

  const uploadAll = useCallback(async (): Promise<string[]> => {
    const ids: string[] = [];
    for (const item of latest.current) {
      if (!item.uploadedId) {
        let uploaded: AgentAttachment;
        try {
          uploaded = await upload(toFile(item));
        } catch (cause) {
          throw new Error(`No se pudo adjuntar ${item.name}: ${messageOf(cause)}`);
        }
        update(latest.current.map((other) => (other.id === item.id ? { ...other, uploadedId: uploaded.id } : other)));
        ids.push(uploaded.id);
      } else {
        ids.push(item.uploadedId);
      }
    }
    return ids;
  }, [upload]);

  const photos: AgentPhoto[] = pending.map((item) => ({ id: item.id, name: item.name, src: photoSrc(item.photo) }));
  const photoOf = (id: string) => pending.find((item) => item.id === id)?.photo ?? null;
  return { photos, photoOf, add, addPhoto, replace, remove, clear, uploadAll };
}
