import { Linking, ScrollView, StyleSheet, View, type StyleProp, type TextStyle } from "react-native";
import { parseMarkup, splitCuadros, type MarkupBlock, type MarkupInline } from "@daimon/core";

import { colors, radius } from "../theme";
import { CuadroCard } from "./CuadroCard";
import { T } from "./ui";

/**
 * Una respuesta de Daimon o de un bot con su formato: lo que en el escritorio pinta react-markdown.
 * Lo de la persona no pasa por acá: se muestra como lo escribió.
 * Un cuadro sin cerrar se está dibujando mientras `writing`; en una respuesta terminada es uno que se cortó.
 */
export function Markup({ text, style, writing }: { text: string; style?: StyleProp<TextStyle>; writing?: boolean }) {
  return (
    <View style={styles.stack}>
      {splitCuadros(text).map((part, index) => {
        if (part.kind === "cuadro") return <CuadroCard key={index} data={part.data} />;
        if (part.kind === "dibujando") {
          return (
            <T key={index} style={styles.drawing}>
              {writing ? "Dibujando el cuadro…" : "El cuadro quedó sin terminar."}
            </T>
          );
        }
        const value = part.kind === "text" ? part.text : part.raw;
        return value.trim() ? <Prose key={index} text={value} style={style} /> : null;
      })}
    </View>
  );
}

function Prose({ text, style }: { text: string; style?: StyleProp<TextStyle> }) {
  const blocks = parseMarkup(text);
  return (
    <View style={styles.stack}>
      {blocks.map((block, index) => {
        switch (block.kind) {
          case "code":
            return (
              <ScrollView key={index} horizontal style={styles.codeBox} contentContainerStyle={styles.codeInner}>
                <T selectable style={[style, styles.codeText]}>
                  {block.text}
                </T>
              </ScrollView>
            );
          case "heading":
            return (
              <T key={index} selectable weight="bold" accessibilityRole="header" style={[style, styles.heading]}>
                <Inlines inlines={block.inlines} />
              </T>
            );
          case "quote":
            return (
              <View key={index} style={styles.quote}>
                <T selectable style={[style, { color: colors.inkMuted }]}>
                  <Inlines inlines={block.inlines} />
                </T>
              </View>
            );
          case "list":
            return (
              <View key={index} style={styles.list}>
                {block.items.map((item, n) => (
                  <View key={n} style={styles.item}>
                    <T style={[style, styles.marker]}>{block.ordered ? `${block.start + n}.` : "•"}</T>
                    <T selectable style={[style, styles.fill]}>
                      <Inlines inlines={item} />
                    </T>
                  </View>
                ))}
              </View>
            );
          case "table":
            return <Table key={index} block={block} style={style} />;
          default:
            return (
              <T key={index} selectable style={style}>
                <Inlines inlines={block.inlines} />
              </T>
            );
        }
      })}
    </View>
  );
}

/** Hasta tres columnas se reparten el ancho; con más, cada una tiene su lugar y la tabla se corre de costado. */
const FIT_COLUMNS = 3;

function Table({ block, style }: { block: Extract<MarkupBlock, { kind: "table" }>; style?: StyleProp<TextStyle> }) {
  const wide = block.head.length > FIT_COLUMNS;
  const row = (cells: MarkupInline[][], key: number, head = false) => (
    <View key={key} style={[styles.row, head && styles.rowHead]}>
      {cells.map((cell, n) => (
        <T key={n} selectable weight={head ? "medium" : "regular"} style={[style, styles.cell, wide ? styles.cellWide : styles.fill, block.right[n] && styles.cellRight]}>
          <Inlines inlines={cell} />
        </T>
      ))}
    </View>
  );
  const table = (
    <View>
      {row(block.head, -1, true)}
      {block.rows.map((cells, n) => row(cells, n))}
    </View>
  );
  return wide ? <ScrollView horizontal>{table}</ScrollView> : table;
}

function Inlines({ inlines }: { inlines: MarkupInline[] }) {
  return inlines.map((piece, index) => {
    const marked = [piece.italic && styles.italic, piece.kind === "code" && styles.inlineCode];
    if (piece.kind === "link") {
      return (
        <T
          key={index}
          weight={piece.bold ? "bold" : "regular"}
          accessibilityRole="link"
          style={[marked, styles.link]}
          onPress={() => void Linking.openURL(piece.href).catch((e: unknown) => console.warn("Daimon: no se pudo abrir el enlace:", e))}
        >
          {piece.text}
        </T>
      );
    }
    if (piece.kind === "text" && !piece.bold && !piece.italic) return piece.text;
    return (
      <T key={index} weight={piece.bold ? "bold" : "regular"} style={marked}>
        {piece.text}
      </T>
    );
  });
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  drawing: { fontSize: 13, color: colors.inkMuted },
  heading: { fontSize: 16 },
  codeBox: { backgroundColor: colors.field, borderRadius: radius.key, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge },
  codeInner: { paddingHorizontal: 12, paddingVertical: 10 },
  codeText: { fontSize: 13, lineHeight: 20, color: colors.inkSoft },
  inlineCode: { backgroundColor: colors.keycap, color: colors.inkSoft, fontSize: 13.5 },
  italic: { fontStyle: "italic" },
  link: { color: colors.accent, textDecorationLine: "underline" },
  quote: { borderLeftWidth: 2, borderLeftColor: colors.divider, paddingLeft: 10 },
  list: { gap: 4 },
  item: { flexDirection: "row", gap: 8 },
  marker: { color: colors.inkMuted },
  fill: { flex: 1 },
  row: { flexDirection: "row", gap: 12, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.edge },
  rowHead: { borderBottomColor: colors.divider },
  cell: { fontSize: 14, lineHeight: 20 },
  cellWide: { width: 120 },
  cellRight: { textAlign: "right" },
});
