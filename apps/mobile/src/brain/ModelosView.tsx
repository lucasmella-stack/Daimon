import { ScrollView, StyleSheet } from "react-native";

import { StackView } from "./StackView";
import { AgentesView } from "./agentes/AgentesView";

/**
 * Cerebro → Modelos en el teléfono, como el del escritorio desde el 28/11: lo que eran Agentes
 * (los modelos locales, las conexiones, el Equipo) y Stack (la voz, la transcripción y la visión)
 * en una sola pantalla, porque las dos elegían qué modelo hace cada trabajo.
 */
export function ModelosView() {
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <AgentesView embedded />
      <StackView embedded />
    </ScrollView>
  );
}

const styles = StyleSheet.create({ content: { paddingBottom: 32 } });
