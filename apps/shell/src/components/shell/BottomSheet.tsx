import type { ReactNode } from 'react';

import { Modal } from '../ui/Modal';

export interface BottomSheetProps {
  open: boolean;
  title: string;
  /** Texto chico bajo el título. */
  description?: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Panel que sube desde abajo, por encima de la vista activa.
 *
 * Es la forma de Ajustes: lo personal se toca y se cierra, no se navega. Es
 * una cáscara sobre `Modal variant="sheet"`, la pieza única para hojas y
 * modales: de ahí salen el velo, la apertura, el foco atrapado y devuelto y la
 * cabecera con el botón de cerrar. La API se conserva para quien lo usa.
 */
export function BottomSheet({ open, title, description, onClose, children }: BottomSheetProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      description={description}
      variant="sheet"
      size="lg"
    >
      {children}
    </Modal>
  );
}
