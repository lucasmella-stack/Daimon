import type { BubbleState } from "@daimon/core";

export const STATE_PARAMS: Record<
  BubbleState,
  { haloRotSec: number; haloOpacity: number; coreFlowSec: number; coreOpacity: number }
> = {
  idle:      { haloRotSec: 20, haloOpacity: 0.42, coreFlowSec: 14, coreOpacity: 0.22 },
  listening: { haloRotSec:  7, haloOpacity: 0.72, coreFlowSec:  5, coreOpacity: 0.36 },
  thinking:  { haloRotSec: 11, haloOpacity: 0.58, coreFlowSec:  8, coreOpacity: 0.28 },
  speaking:  { haloRotSec:  4, haloOpacity: 0.92, coreFlowSec:  2.6, coreOpacity: 0.46 },
};

export const INNER_NODES = [
  { id: 0, x: 167, y: 180, r: 4 },
  { id: 1, x: 235, y: 142, r: 3 },
  { id: 2, x: 332, y: 174, r: 4 },
  { id: 3, x: 374, y: 262, r: 3 },
  { id: 4, x: 309, y: 355, r: 4 },
  { id: 5, x: 205, y: 350, r: 3 },
  { id: 6, x: 138, y: 271, r: 3 },
] as const;

export const NEURAL_PATHS = [
  'M167 180 C208 151 269 139 332 174',
  'M332 174 C371 201 392 235 374 262',
  'M374 262 C356 315 335 344 309 355',
  'M309 355 C268 383 225 381 205 350',
  'M205 350 C162 334 136 306 138 271',
  'M138 271 C126 231 140 203 167 180',
  'M205 350 C248 287 297 237 332 174',
  'M167 180 C217 246 266 303 309 355',
] as const;
