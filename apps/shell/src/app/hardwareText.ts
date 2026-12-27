/** La máquina, como la describe el host en `/health`. */
export interface Hardware {
  gpu_name?: string | null;
  vram_gb?: number | null;
  ram_gb?: number | null;
  cpu_cores?: number | null;
  has_cuda?: boolean;
}

/** La máquina en una línea: "GTX 1650 · 4 GB de VRAM · 30 GB de RAM · 12 núcleos". */
export function describeHardware(hw: Hardware): string {
  const parts = [
    hw.gpu_name ?? (hw.has_cuda ? 'GPU con CUDA' : 'sin GPU'),
    hw.vram_gb ? `${hw.vram_gb} GB de VRAM` : null,
    hw.ram_gb ? `${hw.ram_gb} GB de RAM` : null,
    hw.cpu_cores ? `${hw.cpu_cores} núcleos` : null,
  ];
  return parts.filter(Boolean).join(' · ');
}
