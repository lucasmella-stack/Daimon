const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD)$/;
/** Por debajo de esto un valor («1», «true») aparece en cualquier archivo sin ser la clave. */
const MIN_SECRET_CHARS = 8;

/** Los nombres de las variables secretas cuyo valor quedó escrito en `code`. */
export function leakedSecrets(env: Record<string, string>, code: string): string[] {
  return Object.entries(env)
    .filter(([name, value]) => SECRET_NAME.test(name) && value.length >= MIN_SECRET_CHARS && code.includes(value))
    .map(([name]) => name);
}
