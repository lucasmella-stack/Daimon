// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { mailBrandOf } from '@daimon/core';

import { MailProviderLogo } from './MailProviderLogo';

afterEach(cleanup);

describe('el logo de cada cuenta de correo', () => {
  it.each([
    ['ana@gmail.com', undefined, 'gmail'],
    ['ana@googlemail.com', undefined, 'gmail'],
    ['ana@outlook.com', undefined, 'outlook'],
    ['ana@hotmail.com.ar', undefined, 'outlook'],
    ['x@live.com', undefined, 'outlook'],
    ['x@msn.com', undefined, 'outlook'],
    ['ana@icloud.com', undefined, 'icloud'],
    ['ana@me.com', undefined, 'icloud'],
    ['ana@yahoo.com.ar', undefined, 'yahoo'],
    ['ana@aol.com', undefined, 'aol'],
    ['ana@fastmail.com', undefined, 'fastmail'],
    ['ana@zohomail.com', undefined, 'zoho'],
    ['ana@gmx.net', undefined, 'gmx'],
    ['ana@proton.me', undefined, 'proton'],
    ['ana@tuta.com', undefined, 'tuta'],
    // El proveedor que guardó el host manda sobre el dominio (un dominio propio en Fastmail).
    ['yo@example.com', 'fastmail', 'fastmail'],
    ['yo@example.com', 'outlook', 'outlook'],
    // Un dominio que no se conoce no inventa marca.
    ['yo@example.com', 'otro', null],
    ['yo@example.com', undefined, null],
    // Que el nombre contenga la marca no alcanza: manda el dominio.
    ['gmail.fan@example.com', undefined, null],
  ])('%s (%s) → %s', (email, provider, brand) => {
    expect(mailBrandOf(email, provider)).toBe(brand);
  });

  it('lleva la marca a la vista y un sobre cuando no hay', () => {
    const { container, rerender } = render(<MailProviderLogo email="ana@outlook.com" />);
    expect(container.querySelector('[data-mail-logo="outlook"]')).not.toBeNull();
    rerender(<MailProviderLogo email="ana@icloud.com" />);
    expect(container.querySelector('[data-mail-logo="icloud"] path')).not.toBeNull();
    rerender(<MailProviderLogo email="yo@example.com" />);
    expect(container.querySelector('[data-mail-logo="otro"]')).not.toBeNull();
  });

  it('Gmail y Outlook van con su logo oficial a color, no con una letra ni un ícono plano', () => {
    const { container, rerender } = render(<MailProviderLogo email="ana@gmail.com" />);
    expect(container.querySelector('img[data-mail-logo="gmail"]')?.getAttribute('src')).toBe('/mail/gmail.svg');
    rerender(<MailProviderLogo email="ana@outlook.com" />);
    expect(container.querySelector('img[data-mail-logo="outlook"]')?.getAttribute('src')).toBe('/mail/outlook.svg');
  });
});
