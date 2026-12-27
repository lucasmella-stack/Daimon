// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { emptyProfile } from '../../app/profile';
import { INTERVIEW_INTRO, INTERVIEW_QUESTIONS } from '../../app/profileInterview';
import { shortcutCapture } from '../../app/shortcutCapture';
import { ProfileInterview } from './ProfileInterview';

afterEach(cleanup);

const NO_KEYS = { talk: null, write: null, toggle: null, failed: null };

function setup(over: Partial<Parameters<typeof ProfileInterview>[0]> = {}) {
  const speak = vi.fn<(text: string) => void>();
  const onSave = vi.fn<(entries: ReturnType<typeof emptyProfile>['entries']) => void>();
  const props = {
    profile: emptyProfile(),
    onSave,
    onClose: vi.fn(),
    speak,
    localModel: null,
    keys: NO_KEYS,
    ...over,
  };
  const view = render(<ProfileInterview {...props} />);
  // Los dobles de prueba, aunque `over` los reemplace en las props.
  return { ...props, speak, onSave, view };
}

describe('Daimon pregunta', () => {
  it('avisa una vez, pregunta en voz alta y por escrito, y no repite al redibujar', () => {
    const { speak, view, ...props } = setup();
    expect(screen.getByText(INTERVIEW_INTRO)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));
    expect(screen.getByText(INTERVIEW_QUESTIONS.work)).toBeTruthy();
    view.rerender(<ProfileInterview {...props} speak={vi.fn()} />);

    expect(speak.mock.calls.map(([text]) => text)).toEqual([INTERVIEW_INTRO, INTERVIEW_QUESTIONS.work]);
  });

  it('las cuatro preguntas y la revisión: nada se guarda hasta Guardar, y cada dato con su candado', async () => {
    const { onSave } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));

    for (const text of ['Músico', 'Ordenar mi semana', 'Corto y con ejemplos', 'Rust']) {
      fireEvent.change(screen.getByLabelText('Tu respuesta'), { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Siguiente' }));
      await waitFor(() => expect(screen.queryByText('Anotando…')).toBeNull());
    }

    expect(screen.getByText('Así quedó')).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('switch', { name: /A qué te dedicás/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

    const saved = onSave.mock.calls[0]![0];
    expect(saved.work).toEqual({ text: 'Músico', locked: true });
    expect(saved.grow).toEqual({ text: 'Rust', locked: false });
  });

  it('descartar no guarda nada', async () => {
    const { onSave, onClose } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));
    for (let i = 0; i < 4; i += 1) fireEvent.click(screen.getByRole('button', { name: 'Saltear' }));

    fireEvent.click(screen.getByRole('button', { name: 'Descartar' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('mientras hay una pregunta abierta, Alt+Z dicta en su campo y Alt+X le da el cursor', () => {
    setup();
    expect(shortcutCapture()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));

    act(() => shortcutCapture()?.onTranscript('soy músico'));
    act(() => shortcutCapture()?.onTranscript('y programo'));
    expect((screen.getByLabelText('Tu respuesta') as HTMLTextAreaElement).value).toBe('soy músico y programo');

    act(() => shortcutCapture()?.onWrite());
    expect(document.activeElement).toBe(screen.getByLabelText('Tu respuesta'));
  });

  it('al cerrar el recorrido suelta los atajos', () => {
    const { view } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));
    expect(shortcutCapture()).not.toBeNull();

    view.unmount();

    expect(shortcutCapture()).toBeNull();
  });

  it('las teclas se dibujan sólo si el sistema las aprobó', () => {
    const { view } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));
    expect(screen.queryByText('Alt+Z')).toBeNull();
    view.unmount();

    setup({ keys: { ...NO_KEYS, talk: 'Alt+Z', write: 'Alt+X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));
    expect(screen.getByText('Alt+Z')).toBeTruthy();
    expect(screen.getByText('Alt+X')).toBeTruthy();
  });

  it('sin voz, pregunta sólo por escrito', () => {
    setup({ speak: undefined });
    fireEvent.click(screen.getByRole('button', { name: 'Empezar' }));
    expect(screen.getByText(INTERVIEW_QUESTIONS.work)).toBeTruthy();
  });
});
