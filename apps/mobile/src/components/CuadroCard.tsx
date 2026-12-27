import { StyleSheet, View } from "react-native";
import { cuadroDibujo, type Cuadro } from "@daimon/core";

import { colors } from "../theme";
import { T } from "./ui";

/**
 * El cuadro explicativo de una respuesta: el mismo que dibuja el escritorio (`cuadro.tsx`), en una columna.
 * Va sin recuadros: líneas finas arriba, abajo y entre partes, que en una pantalla angosta dejan más lugar.
 */
export function CuadroCard({ data }: { data: Cuadro }) {
  const tipo = cuadroDibujo(data);
  const top = Math.max(...data.items.map((item) => item.valor ?? 0)) || 1;
  return (
    <View accessibilityLabel={data.titulo} style={styles.card}>
      <T weight="bold" style={styles.title}>
        {data.titulo}
      </T>
      {data.items.map((item, index) => (
        <View key={`${item.nombre}-${index}`} style={[styles.row, index > 0 && styles.divided]}>
          {tipo === "pasos" && <T style={styles.step}>{index + 1}</T>}
          <View style={styles.fill}>
            <View style={styles.names}>
              <T style={[styles.name, styles.fill]}>{item.nombre}</T>
              {tipo === "barras" && (
                <T style={styles.note}>
                  {String(Math.round((item.valor ?? 0) * 100) / 100).replace(".", ",")}
                  {item.nota ? ` ${item.nota}` : ""}
                </T>
              )}
            </View>
            {tipo === "barras" ? (
              <View style={styles.track}>
                <View style={[styles.bar, { width: `${((item.valor ?? 0) / top) * 100}%` }]} />
              </View>
            ) : (
              item.nota && <T style={styles.note}>{item.nota}</T>
            )}
          </View>
        </View>
      ))}
      {data.definiciones.length > 0 && (
        <View style={[styles.definitions, styles.divided]}>
          {data.definiciones.map((def, index) => (
            <T key={`${def.termino}-${index}`} style={styles.note}>
              <T style={styles.term}>{def.termino}: </T>
              {def.significado}
            </T>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.divider, paddingVertical: 10 },
  title: { fontSize: 15, color: colors.ink, paddingBottom: 4 },
  row: { flexDirection: "row", gap: 10, paddingVertical: 8 },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.divider },
  step: { minWidth: 14, fontSize: 14, lineHeight: 20, color: colors.inkFaint },
  names: { flexDirection: "row", gap: 10, alignItems: "baseline" },
  fill: { flex: 1, minWidth: 0 },
  name: { fontSize: 14.5, lineHeight: 20, color: colors.ink },
  note: { fontSize: 13, lineHeight: 19, color: colors.inkMuted },
  term: { color: colors.inkSoft },
  track: { height: 6, marginTop: 6, borderRadius: 3, backgroundColor: colors.field, overflow: "hidden" },
  bar: { height: 6, borderRadius: 3, backgroundColor: colors.accent },
  definitions: { gap: 4, paddingTop: 8 },
});
