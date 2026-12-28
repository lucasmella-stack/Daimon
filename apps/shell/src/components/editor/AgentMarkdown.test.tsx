// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { AgentMarkdown } from './AgentMarkdown';
import css from '../../index.css?raw';

afterEach(cleanup);

describe('AgentMarkdown', () => {
  // 28/12, Lucas: los códigos que da el Editor no tenían un ícono para copiarlos.
  it('cada bloque de código tiene su ícono, y copia sólo ese código sin el renglón final', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    render(<AgentMarkdown text={'Usá `pnpm`.\n\n```bash\npnpm install\n  pnpm dev\n```\n\n```\notro\n```'} />);
    const buttons = screen.getAllByRole('button', { name: 'Copiar' });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]!);
    expect(writeText.mock.calls).toEqual([['pnpm install\n  pnpm dev']]);
    expect(await screen.findByRole('button', { name: 'Copiado' })).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it('los títulos y las negritas se ven con formato', () => {
    const { container } = render(<AgentMarkdown text={'## Pendientes\n\n**Bloqueantes:** ninguno'} />);
    expect(screen.getByRole('heading', { name: 'Pendientes' })).toBeTruthy();
    expect(container.querySelector('strong')?.textContent).toBe('Bloqueantes:');
    expect(container.textContent).not.toContain('##');
    expect(container.textContent).not.toContain('**');
  });

  it('el HTML se muestra como texto', () => {
    const { container } = render(<AgentMarkdown text={'<script>alert(1)</script>'} />);
    expect(container.querySelector('script')).toBeNull();
  });

  it('un link no navega', () => {
    const { container } = render(<AgentMarkdown text={'[docs](https://ejemplo.test)'} />);
    expect(container.querySelector('a[href]')).toBeNull();
    expect(screen.getByText('docs')).toBeTruthy();
  });

  it('se lee un poco más grande que el resto: 15 px con renglones aireados', () => {
    const { container } = render(<AgentMarkdown text={'Hola'} />);
    expect(container.firstElementChild?.className).toContain('text-[15px]');
    expect(container.firstElementChild?.className).toContain('leading-[1.7]');
  });

  it('las tablas del modelo se ven como tabla también en el Editor, sin leer $ como fórmula', () => {
    const { container } = render(<AgentMarkdown text={'| a | b |\n|---|---|\n| $HOME | 2 |'} />);
    expect(container.querySelector('table')).toBeTruthy();
    expect(container.querySelector('.katex')).toBeNull();
    expect(container.textContent).toContain('$HOME');
  });

  it('las citas y las líneas divisorias tienen su forma', () => {
    const { container } = render(<AgentMarkdown text={'> ojo con esto\n\n---\n\nsigue'} />);
    expect(container.querySelector('blockquote')?.className).toContain('border-l');
    expect(container.querySelector('hr')).toBeTruthy();
  });

  it('lo importante (negrita) lleva resaltador en el Editor, no en la prosa de Proyectos', () => {
    const editor = render(<AgentMarkdown text={'Ojo: **no corrí los tests**.'} />);
    expect(editor.container.querySelector('strong')?.className).toContain('ed-resaltado');
    cleanup();
    const prose = render(<AgentMarkdown text={'Ojo: **no corrí los tests**.'} prose />);
    expect(prose.container.querySelector('strong')?.className).not.toContain('ed-resaltado');
  });

  it('el resaltador cubre la palabra entera con un fondo calmo del color de los ojos (18/12)', () => {
    const rules = css.match(/[^{}]*\.ed-resaltado\s*\{[^}]*\}/g) ?? [];
    const rule = rules[0] ?? '';
    // Fondo parejo, no una franja: la de la mitad de abajo cortaba las letras al medio.
    expect(rule).toMatch(/background-color:\s*color-mix\([^;]*--color-crt-eye-glow/);
    for (const r of rules) expect(r).not.toMatch(/linear-gradient/);
    // Suave: el color de los ojos a 22 % como mucho, para que no canse al leer.
    const pct = Number(rule.match(/--color-crt-eye-glow\)?\s*(\d+)%/)?.[1] ?? 100);
    expect(pct).toBeLessThanOrEqual(22);
    expect(rule).toMatch(/\sbox-decoration-break:\s*clone/);
  });

  // 20/12: en los temas oscuros la pastilla del código era la tarjeta, casi el mismo color que el fondo del chat.
  it('el código en línea tiene su pastilla, que en los temas oscuros no es la tarjeta', () => {
    const { container } = render(<AgentMarkdown text={'Mirá `precios.py`.'} />);
    expect(container.querySelector('code')?.className).toContain('ed-code');
    const base = css.match(/\n\.ed-code:not\(pre code\)\s*\{[^}]*\}/)?.[0] ?? '';
    expect(base).toMatch(/background-color:\s*color-mix\([^;]*--ed-text/);
    expect(base).not.toMatch(/--ed-card/);
  });

  it('las imágenes no se cargan', () => {
    const { container } = render(<AgentMarkdown text={'![x](https://ejemplo.test/x.png)'} />);
    expect(container.querySelector('img')).toBeNull();
  });
});
