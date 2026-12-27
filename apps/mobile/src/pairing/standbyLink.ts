import { standbyRejected } from "../relay/standby";
import { parsePairingQr, redeemQr, type Pairing, type Standby } from "./pairing";

type Ask = (path: string, init?: RequestInit) => Promise<Response>;

/**
 * Deja al teléfono con el mismo servidor que tiene su PC. `undefined`: no hay nada que cambiar (o la PC no contesta);
 * `null`: la PC ya no tiene servidor; si no, el servidor nuevo.
 */
export async function findStandby(pairing: Pairing, ask: Ask, redeem = redeemQr): Promise<Standby | null | undefined> {
  const res = await ask("/v1/phone/standby");
  if (!res.ok) return undefined;
  const { pc } = (await res.json()) as { pc: string | null };
  if (!pc) return pairing.standby ? null : undefined;
  if (pairing.standby?.pc === pc && !standbyRejected(pairing.standby.token)) return undefined;
  const code = await ask("/v1/phone/standby", { method: "POST" });
  if (!code.ok) return undefined;
  const qr = parsePairingQr(((await code.json()) as { qr: string }).qr);
  if (!qr?.relay || !qr.pc || !qr.pk) return undefined;
  const { token } = await redeem(qr, pairing.name || "Teléfono");
  return { relay: qr.relay, pc: qr.pc, pk: qr.pk, token };
}
