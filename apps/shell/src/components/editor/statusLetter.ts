/** La letra y el color de un cambio, como en VS Code: U y A verdes, D roja, R azul, M ámbar. */
export function statusLetter(code: string): { letter: string; tone: string } {
  if (code.includes('?')) return { letter: 'U', tone: 'text-emerald-400' };
  if (code.includes('A')) return { letter: 'A', tone: 'text-emerald-400' };
  if (code.includes('D')) return { letter: 'D', tone: 'text-rose-400' };
  if (code.includes('R')) return { letter: 'R', tone: 'text-sky-400' };
  return { letter: 'M', tone: 'text-amber-400' };
}
