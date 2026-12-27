import { useCallback, useEffect, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { CONNECTOR_GROUPS, CONNECTORS, type ConnectionsStatus, type DControlStatus, type MailStatus } from "@daimon/core";

import { fetchConnections, fetchDControl, mailClient } from "../bots/client";
import { ConnectorIcon, MailLogo } from "../components/BrandIcons";
import { HelpButton, HelpText } from "../components/HelpHint";
import { Retry } from "../components/Retry";
import { T } from "../components/ui";
import { colors } from "../theme";
import { GroupLabel, InfoText } from "./agentes/parts";

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** La ficha de un servicio, como la del escritorio: logo, nombre con su «?» y el estado en un punto. */
function Tile({ id, title, what, connected }: { id: string; title: string; what?: string; connected: boolean | null }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.tile}>
      <View style={styles.tileRow}>
        <ConnectorIcon id={id} />
        <View style={styles.flex}>
          <View style={styles.nameRow}>
            <T numberOfLines={1} accessibilityLabel={connected === false ? `${title}, sin conectar` : title} style={styles.name}>
              {title}
            </T>
            {what ? <HelpButton label={title} open={open} onPress={() => setOpen((value) => !value)} /> : null}
          </View>
          {/* Casi todas están sin conectar: sólo se escribe lo que sí lo está. */}
          {connected && (
            <View style={styles.stateRow}>
              <View style={[styles.dot, { backgroundColor: "#10b981" }]} />
              <T style={styles.tileState}>conectado</T>
            </View>
          )}
        </View>
      </View>
      {open && what && <HelpText>{what}</HelpText>}
    </View>
  );
}

/**
 * Cerebro → Conexiones en el teléfono (antes Complementos), como el del escritorio desde el 28/11:
 * el correo y los servicios en sus grupos (Código y servidores, Trabajo, Diseño y sitios,
 * Documentación abierta), con lo que ya está conectado en la PC. Conectar se pide desde un bot
 * (`app/conectar/[bot].tsx`, 23/12); los tokens, quitar o probar, en la PC: acá no hay secretos.
 */
export function ConexionesView() {
  const [mail, setMail] = useState<MailStatus | null>(null);
  const [mailError, setMailError] = useState<string | null>(null);
  const [dControl, setDControl] = useState<DControlStatus | null>(null);
  const [status, setStatus] = useState<ConnectionsStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);

  const load = useCallback(() => {
    let alive = true;
    setMailError(null);
    setStatusError(null);
    mailClient
      .fetchStatus()
      .then((value) => alive && setMail(value))
      .catch((cause: unknown) => alive && setMailError(message(cause)));
    fetchDControl()
      .then((value) => alive && setDControl(value))
      .catch((cause: unknown) => console.warn("Daimon: no se pudo leer D-Control:", cause));
    fetchConnections()
      .then((value) => alive && setStatus(value))
      .catch((cause: unknown) => alive && setStatusError(message(cause)));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => load(), [load]);

  // `null`: todavía no se sabe (o el host no lo dice); no se afirma «sin conectar» sin haberlo leído.
  const isConnected = (id: string): boolean | null => {
    if (id === "d-control") return dControl ? dControl.configured : null;
    // Con la llave puesta el host no dice nada: «sin conectar» sería inventado.
    if (!status || status.locked) return null;
    return Boolean(status.connected[id]);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <GroupLabel label="Correo" help="Para conectar algo nuevo, tocá el nombre de un bot y entrá en «Conectar». Los tokens, quitar o probar, en la PC." />
      {mailError && <InfoText>{mailError}</InfoText>}
      {!mail && !mailError && <InfoText>Leyendo el correo…</InfoText>}
      {mail?.locked && <InfoText>La bóveda del correo no se puede leer: hay que volver a conectarlo en la PC.</InfoText>}
      {mail && mail.accounts.length === 0 && !mail.locked && <InfoText>No hay cuentas de Gmail conectadas.</InfoText>}
      {mail?.accounts.map((account) => (
        <View key={account.email} style={styles.row}>
          <MailLogo email={account.email} />
          <T numberOfLines={1} style={[styles.flex, styles.title]}>
            {account.email}
          </T>
          <T style={[styles.state, account.status === "reconnect" && { color: colors.danger }]}>{account.status === "ok" ? "conectada" : "volver a conectar"}</T>
        </View>
      ))}

      {statusError && statusError !== mailError && <InfoText>{statusError}</InfoText>}
      {(mailError || statusError) && <Retry onPress={load} />}
      {status?.locked && <InfoText>Las conexiones están bajo llave en la PC: abrilas ahí para ver cuáles están.</InfoText>}
      {CONNECTOR_GROUPS.map((group) => (
        <View key={group.id} accessibilityLabel={group.label}>
          <GroupLabel label={group.label} />
          <View style={styles.grid}>
            {CONNECTORS.filter((connector) => connector.group === group.id).map((connector) => (
              <Tile key={connector.id} id={connector.id} title={connector.label} what={connector.what} connected={isConnected(connector.id)} />
            ))}
            {group.id === "code" &&
              status?.custom.map((server) => <Tile key={server.id} id={server.id} title={server.label} what="Agregado por dirección" connected={server.connected} />)}
          </View>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  content: { padding: 12, paddingBottom: 32 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.edge },
  title: { fontSize: 14, color: colors.ink },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tile: { width: "48.6%", backgroundColor: colors.userBubble, borderRadius: 12, padding: 12 },
  tileRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 36 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  name: { flexShrink: 1, fontSize: 13.5, color: colors.ink },
  stateRow: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 3 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  tileState: { fontSize: 11.5, color: colors.inkFaint },
  state: { fontSize: 12, color: colors.inkMuted },
});
