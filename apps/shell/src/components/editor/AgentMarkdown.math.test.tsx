// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { AgentMarkdown } from './AgentMarkdown';

afterEach(cleanup);

describe('AgentMarkdown con fórmulas', () => {
  it('pinta con KaTeX las fórmulas de una respuesta de Proyectos', () => {
    const { container } = render(<AgentMarkdown text={'Está a $39^\\circ 20\'$ de latitud.'} prose />);
    expect(container.querySelector('.katex')).not.toBeNull();
    // Lo que se ve no es el LaTeX crudo que confundía («elevado a barra circ»).
    expect(container.querySelector('.katex-html')?.textContent).not.toContain('\\circ');
  });

  it('entiende también \\(…\\) y \\[…\\]', () => {
    const { container } = render(<AgentMarkdown text={'Inline \\(a^2+b^2=c^2\\) y bloque \\[E=mc^2\\]'} prose />);
    expect(container.querySelectorAll('.katex').length).toBe(2);
    expect(container.querySelector('.katex-display')).not.toBeNull();
  });

  it('no toca el código ni confunde precios con fórmulas', () => {
    const { container } = render(
      <AgentMarkdown prose text={'Usá `\\(\\d+\\)` en el regex.\n\n```python\nr"\\(\\d+\\)"\n```\n\nEl plan cuesta $5 al mes y el otro $10.'} />,
    );
    expect(container.querySelector('.katex')).toBeNull();
    expect(container.textContent).toContain('\\(\\d+\\)');
    expect(container.textContent).toContain('$5 al mes');
    expect(container.textContent).toContain('$10.');
  });

  it('una fórmula que empieza por cifra no se confunde con un precio', () => {
    const { container } = render(<AgentMarkdown prose text={'Sea $2 + x$ la suma, y $2 \\cdot x = 4$ la condición. Cuesta $5 al mes.'} />);
    expect(container.querySelectorAll('.katex').length).toBe(2);
    expect(container.textContent).toContain('$5 al mes');
  });

  it('pinta las tablas de una respuesta', () => {
    const { container } = render(<AgentMarkdown prose text={'| Rol | Persona |\n|---|---|\n| Coordinadora | Marta |'} />);
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelectorAll('td').length).toBe(2);
  });

  it('en el editor un $HOME sigue siendo texto', () => {
    const { container } = render(<AgentMarkdown text={'Exportá $HOME y $PATH antes de correr.'} />);
    expect(container.querySelector('.katex')).toBeNull();
    expect(container.textContent).toContain('$HOME');
  });
});
