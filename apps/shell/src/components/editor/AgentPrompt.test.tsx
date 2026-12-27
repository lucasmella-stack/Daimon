// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { AgentPrompt } from './AgentPrompt';

vi.mock('./ModelSelect', () => ({
  ModelSelect: ({ compact }: { compact?: boolean }) => <div data-testid="model-select" data-compact={String(Boolean(compact))} />,
}));

afterEach(cleanup);

function renderPrompt(overrides: Partial<React.ComponentProps<typeof AgentPrompt>> = {}) {
  const onSubmit = vi.fn();
  render(
    <AgentPrompt
      draft="Corregí el parser"
      onDraftChange={() => {}}
      onSubmit={onSubmit}
      models={[]}
      modelId=""
      onSelectModel={() => {}}
      modelMode="local"
      onModeChange={() => {}}
      {...overrides}
    />,
  );
  return onSubmit;
}

describe('AgentPrompt', () => {
  it('submits the editor task through its form', () => {
    const onSubmit = renderPrompt();
    const input = screen.getByPlaceholderText('Planeá, construí — / para módulos, @ para contexto');
    fireEvent.submit(input.closest('form')!);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('shows an actionable failure in the prompt instead of hiding it in Terminal', () => {
    renderPrompt({
      feedback: { tone: 'error', text: 'Elegí “Clonar repo…” para iniciar el equipo.' },
    });
    expect(screen.getByRole('alert').textContent).toContain('Clonar repo');
  });

  it('does not submit twice while the team is being prepared', () => {
    const onSubmit = renderPrompt({ submitting: true });
    const input = screen.getByPlaceholderText('Planeá, construí — / para módulos, @ para contexto');
    fireEvent.submit(input.closest('form')!);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('Enter sin shift envía la tarea', () => {
    const onSubmit = renderPrompt();
    const input = screen.getByPlaceholderText('Planeá, construí — / para módulos, @ para contexto');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('Shift+Enter no envía: es un salto de línea', () => {
    const onSubmit = renderPrompt();
    const input = screen.getByPlaceholderText('Planeá, construí — / para módulos, @ para contexto');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('no envía con el draft vacío', () => {
    const onSubmit = renderPrompt({ draft: '' });
    const input = screen.getByPlaceholderText('Planeá, construí — / para módulos, @ para contexto');
    fireEvent.submit(input.closest('form')!);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

/**
 * Mismo defecto que en el chat: el desplegable de ModelSelect sube
 * (`absolute bottom-full`, 341px) y un envoltorio con `overflow-hidden` de
 * 32px lo recorta entero. Se dibuja, pero el clic lo recibe el fondo invisible
 * que cierra el menú. Acá llegó copiado del chat en a53b1ed, buscando que las
 * dos vistas encogieran igual; `min-w-0 shrink` alcanza para eso, porque
 * ModelSelect ya trunca su etiqueta por su cuenta.
 */
describe('AgentPrompt: el desplegable del selector de modelo no queda recortado', () => {
  it('no envuelve el selector de modelo en un contenedor que recorte el desborde', () => {
    renderPrompt();
    const ranura = screen.getByTestId('model-select');

    const recortan: string[] = [];
    for (let el = ranura.parentElement; el; el = el.parentElement) {
      if (/(^|\s)overflow-hidden(\s|$)/.test(el.className)) recortan.push(el.className);
    }

    expect(recortan).toEqual([]);
  });

  it('queda minimalista: sin chips de carpeta ni selector de workspace arriba del input', () => {
    renderPrompt();
    // El selector de carpeta se mudó a la barra izquierda (Carpeta de trabajo).
    expect(screen.queryByTitle('Elegir carpeta o repositorio de trabajo')).toBeNull();
    expect(screen.queryByText('Local')).toBeNull();
  });

  it('el + conserva sus tres opciones', () => {
    renderPrompt();
    fireEvent.click(screen.getByLabelText('Agregar contexto'));
    expect(screen.getByText('Adjuntar archivo o imagen')).toBeTruthy();
    expect(screen.getByText('Mencionar contexto')).toBeTruthy();
    expect(screen.getByText('Invocar módulo')).toBeTruthy();
  });
});

describe('AgentPrompt: ajustes de input', () => {
  afterEach(() => localStorage.clear());

  it('el micrófono es el mismo del chat: ícono suelto, sin el círculo lleno', () => {
    renderPrompt({ onDictate: () => {} });
    const mic = screen.getByRole('button', { name: 'Dictar por voz' });
    expect(mic.className).not.toContain('bg-(--ed-text)');
    expect(mic.className).toContain('rounded-full');
  });

  it('el menú + no lleva descripción debajo de cada opción', () => {
    renderPrompt();
    fireEvent.click(screen.getByRole('button', { name: 'Agregar contexto' }));
    expect(screen.getByRole('menuitem', { name: /Adjuntar archivo o imagen/ })).toBeTruthy();
    expect(screen.queryByText('PNG, JPEG, WebP o texto')).toBeNull();
    expect(screen.queryByText(/trae un módulo de conocimiento/)).toBeNull();
  });

  it('al lado del + está el modo, que arranca en Auto', () => {
    renderPrompt();
    expect(screen.getByRole('button', { name: 'Modo: Auto' })).toBeTruthy();
  });
});

describe('AgentPrompt: complementos en el +', () => {
  it('debajo de las 3 opciones están los complementos, y elegir uno pide abrir Ajustes en él', () => {
    const seen: string[] = [];
    renderPrompt({ onConnect: (id) => seen.push(id) });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar contexto' }));
    const rows = screen.getAllByRole('menuitem').map((row) => row.textContent);
    expect(rows.slice(0, 3)).toEqual(['Adjuntar archivo o imagen', 'Mencionar contexto', 'Invocar módulo']);
    expect(screen.getByText('Conexiones')).toBeTruthy();
    expect(rows).toContain('D-Control');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cloudflare' }));
    expect(seen).toEqual(['cloudflare']);
  });
});

describe('AgentPrompt · sugerencia', () => {
  it('con el cuadro vacío la sugerencia se ve en gris y Tab la acepta', () => {
    const onAcceptSuggestion = vi.fn();
    renderPrompt({ draft: '', suggestion: 'Integrar los cambios', onAcceptSuggestion });
    const input = screen.getByRole('textbox') as HTMLTextAreaElement;
    // Sin el «⇥ Tab» al lado: Claude tampoco lo escribe, y Tab la acepta igual.
    expect(input.placeholder).toBe('Integrar los cambios');
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(onAcceptSuggestion).toHaveBeenCalledOnce();
  });

  // «si presiono la flecha derecha que se rellene el input, como en Claude».
  it('con el cuadro vacío, la flecha derecha también acepta la sugerencia', () => {
    const onAcceptSuggestion = vi.fn();
    renderPrompt({ draft: '', suggestion: 'Integrar los cambios', onAcceptSuggestion });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowRight' });
    expect(onAcceptSuggestion).toHaveBeenCalledOnce();
  });

  it('escribiendo, la flecha derecha mueve el cursor y no toma la sugerencia', () => {
    const onAcceptSuggestion = vi.fn();
    renderPrompt({ draft: 'otra cosa', suggestion: 'Integrar los cambios', onAcceptSuggestion });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'ArrowRight' });
    expect(onAcceptSuggestion).not.toHaveBeenCalled();
  });

  it('escribiendo, Tab no la toma', () => {
    const onAcceptSuggestion = vi.fn();
    renderPrompt({ draft: 'otra cosa', suggestion: 'Integrar los cambios', onAcceptSuggestion });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Tab' });
    expect(onAcceptSuggestion).not.toHaveBeenCalled();
  });
});

describe('AgentPrompt · compacto', () => {
  it('el texto va en la misma fila que el + y el modelo, y el modelo se muestra corto', () => {
    renderPrompt({ draft: '' });
    const box = screen.getByRole('textbox').parentElement!;
    expect(box.className).not.toContain('basis-full');
    expect(screen.getByTestId('model-select').dataset.compact).toBe('true');
  });

  it('el modelo queda afuera del cuadro, debajo, como en Claude Code', () => {
    renderPrompt({ draft: '' });
    const form = screen.getByRole('textbox').closest('form')!;
    expect(form.contains(screen.getByTestId('model-select'))).toBe(false);
  });
});

describe('AgentPrompt · fotos', () => {
  it('cada foto es una miniatura: tocarla la abre para marcar y la cruz la saca', () => {
    const onEditPhoto = vi.fn();
    const onRemovePhoto = vi.fn();
    renderPrompt({
      photos: [{ id: 'foto-1', name: 'captura.png', src: 'data:image/png;base64,QUJD' }],
      onEditPhoto,
      onRemovePhoto,
    });
    expect((screen.getByAltText('Foto adjunta') as HTMLImageElement).src).toBe('data:image/png;base64,QUJD');
    fireEvent.click(screen.getByRole('button', { name: 'Marcar la foto' }));
    expect(onEditPhoto).toHaveBeenCalledWith('foto-1');
    fireEvent.click(screen.getByRole('button', { name: 'Quitar la foto' }));
    expect(onRemovePhoto).toHaveBeenCalledWith('foto-1');
  });

  it('pegar una imagen en el cuadro la adjunta', () => {
    const onPasteImage = vi.fn();
    renderPrompt({ onPasteImage });
    const image = new File(['x'], 'captura.png', { type: 'image/png' });
    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { files: [image], getData: () => '' } });
    expect(onPasteImage).toHaveBeenCalledWith(image);
  });
});

describe("AgentPrompt · parar la corrida", () => {
  it("con la corrida trabajando hay un cuadrado que la para", () => {
    const onStop = vi.fn();
    renderPrompt({ onStop });
    fireEvent.click(screen.getByRole("button", { name: "Detener la corrida" }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it("sin corrida no hay cuadrado", () => {
    renderPrompt();
    expect(screen.queryByRole("button", { name: "Detener la corrida" })).toBeNull();
  });
});
