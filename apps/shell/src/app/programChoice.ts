/**
 * Un programa con suscripción propia (Claude Code) como elección del selector de modelo.
 *
 * «que se vea como el chat de la app pero dentro de Daimon». El Editor ya sabía
 * mandarle una corrida a Claude Code sin terminal, pero sólo si se lo elegía como Peón en Ajustes:
 * desde el chat no había cómo saber quién iba a escribir. Acá es una opción más del desplegable,
 * con su logo; elegirla hace que la corrida viaje con ese programa como escritor (lo decide
 * `teamChoiceFor`). Elegir un modelo o el Equipo en el Editor la suelta. Por ahora sólo la mira el
 * Editor: el modo Work del chat sigue con su modelo o el Equipo.
 *
 * Desde el 30/11 cada modelo del programa es una entrada más («Claude Opus», «Claude Sonnet»…),
 * para no tener que ir a la terminal a cambiarlo. La lista la da el host (`models` de
 * `cli-agents`): son los alias del programa, que siguen solos al modelo más nuevo de su familia.
 */

import { useCallback, useEffect, useState } from 'react';

import { listCliAgents, type CliAgentStatus } from './cliAgentsApi';
import { logger } from './logger';
import { loadFromStorage, saveToStorage } from './storage';
import { announceEditorChoice, EDITOR_CHOICE_EVENT } from './editorChoiceEvent';

export const PROGRAM_STORAGE_KEY = 'daimon.program';

/** Los programas que el desplegable ofrece. Cada uno es un escritor que el host ya sabe correr. */
export const PROGRAMS = [
  { id: 'claude-code', label: 'Claude Code', family: 'Claude', brand: 'anthropic' },
  // Gemini con la suscripción de Google, por Antigravity CLI (`agy`). Lucas, 13/12.
  { id: 'antigravity', label: 'Gemini', family: 'Gemini', brand: 'google' },
] as const;

type ProgramWriter = (typeof PROGRAMS)[number]['id'];

/** La elección guardada: el programa solo (`claude-code`) o con su modelo (`claude-code:opus`). */
export type ProgramId = string;

export interface ProgramOption {
  id: ProgramId;
  label: string;
  /** La marca que le pone el logo (`ModelBrandIcon`). */
  brand: (typeof PROGRAMS)[number]['brand'];
  /** Los niveles de esfuerzo que el programa acepta; vacío si no deja elegir. */
  efforts: string[];
  /** El programa está instalado pero sin la sesión iniciada: no puede correr hasta entrar. */
  signedOut?: boolean;
}

/** Igual que `CLI_MODEL` en el host: un alias o un nombre de modelo, nunca algo con forma de bandera. */
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,79}$/;

/**
 * Quién escribe y con qué modelo, a partir de una elección. `null` si no es un programa conocido.
 * Sin modelo, el programa corre con el que tenga por defecto.
 */
export function programWriter(choice: unknown): { writerAgent: ProgramWriter; writerModel?: string } | null {
  if (typeof choice !== 'string') return null;
  const cut = choice.indexOf(':');
  const program = PROGRAMS.find((item) => item.id === (cut < 0 ? choice : choice.slice(0, cut)));
  if (!program) return null;
  if (cut < 0) return { writerAgent: program.id };
  const model = choice.slice(cut + 1);
  return MODEL.test(model) ? { writerAgent: program.id, writerModel: model } : null;
}

/** El programa elegido, o `null`. Lo guardado que no es uno conocido cuenta como ninguno. */
export function readProgramSelected(): ProgramId | null {
  const saved = loadFromStorage<unknown>(PROGRAM_STORAGE_KEY, null);
  return programWriter(saved) ? (saved as ProgramId) : null;
}

export function saveProgramSelected(program: ProgramId | null): void {
  saveToStorage(PROGRAM_STORAGE_KEY, program);
  announceEditorChoice();
}

/** La elección guardada, con su setter que también la guarda. */
export function useProgramSelection(): [ProgramId | null, (program: ProgramId | null) => void] {
  const [selected, setSelected] = useState<ProgramId | null>(readProgramSelected);
  // Elegir un modelo en el Chat también lo suelta (17/12): el Editor abierto lo relee.
  useEffect(() => {
    const reread = () => setSelected(readProgramSelected());
    window.addEventListener(EDITOR_CHOICE_EVENT, reread);
    return () => window.removeEventListener(EDITOR_CHOICE_EVENT, reread);
  }, []);
  const select = useCallback((next: ProgramId | null) => {
    // Primero se guarda (avisa y el propio oyente relee) y después manda lo elegido: si guardar
    // falla, la elección no vuelve atrás.
    saveProgramSelected(next);
    setSelected(next);
  }, []);
  return [selected, select];
}

/**
 * Lo que se ofrece de los programas instalados en esta máquina, según el host: sus
 * modelos, uno por entrada; si el host no los conoce, el programa a secas con el que tenga por defecto.
 */
export function installedPrograms(clis: readonly CliAgentStatus[]): ProgramOption[] {
  return PROGRAMS.flatMap((program) => {
    const cli = clis.find((item) => item.id === program.id && item.installed);
    if (!cli) return [];
    const models = (cli.models ?? []).filter((model) => MODEL.test(model.id));
    const efforts = (cli.efforts ?? []).filter((effort) => /^[a-z]{2,12}$/.test(effort));
    const shared = { brand: program.brand, efforts, ...(cli.signedIn === false ? { signedOut: true } : {}) };
    const byModel = models.map((model) => ({ id: `${program.id}:${model.id}`, label: `${program.family} ${model.label}`, ...shared }));
    // Con la lista de modelos a la vista, «Claude Code» a secas sobra: parecía un modelo más y no
    // decía cuál. Queda sólo si el host no sabe qué modelos tiene el programa.
    return byModel.length > 0 ? byModel : [{ id: program.id, label: program.label, ...shared }];
  });
}

let installed: Promise<ProgramOption[]> | null = null;
/** La última lista que llegó: la que está mostrando el desplegable. */
let known: readonly ProgramOption[] = [];

/** Los programas instalados, según el host, pedidos una vez y compartidos; vacío si el host no responde. */
export function loadInstalledPrograms(refresh = false): Promise<ProgramOption[]> {
  if (installed && !refresh) return installed;
  const asked: Promise<ProgramOption[]> = listCliAgents()
    .then(({ clis }) => installedPrograms(clis))
    .catch((error: unknown): ProgramOption[] => {
      logger.warn('No se pudo saber qué programas hay instalados', error);
      if (installed === asked) installed = null;
      return [];
    })
    .then((list) => {
      known = list;
      return list;
    });
  installed = asked;
  return asked;
}

/** El programa elegido, si está entre los instalados: el desplegable lo muestra y el pedido sale con él. */
export function activeProgram(selected: ProgramId | null, programs: readonly ProgramOption[]): ProgramId | null {
  return selected && programs.some((item) => item.id === selected) ? selected : null;
}

/**
 * Con qué programa sale el pedido: el que muestra el desplegable. 20/12: el chat leía la elección guardada sin mirar
 * si estaba instalado y el desplegable mostraba otro modelo. Mientras la lista no llegó, o si el host no responde,
 * no sale ninguno. No pide nada a la red: el envío no espera.
 */
export function readActiveProgram(): ProgramId | null {
  return activeProgram(readProgramSelected(), known);
}

/** Los programas instalados, según el host; vacío si el host no responde. El chat y el editor los ofrecen. */
export function useInstalledPrograms(): ProgramOption[] {
  const [programs, setPrograms] = useState<ProgramOption[]>([]);
  useEffect(() => {
    let alive = true;
    void loadInstalledPrograms(true).then((list) => {
      if (alive) setPrograms(list);
    });
    return () => {
      alive = false;
    };
  }, []);
  return programs;
}
