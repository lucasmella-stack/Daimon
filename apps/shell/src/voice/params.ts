/** Safely read a string-valued param from a loosely-typed voice-profile params bag. */
export function getStringParam(
  params: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = params?.[key];
  return typeof value === 'string' ? value : undefined;
}
