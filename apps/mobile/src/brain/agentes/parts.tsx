import { useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { HelpButton } from "../../components/HelpHint";

import { T } from "../../components/ui";
import { colors } from "../../theme";

/** El rótulo de un grupo (`GroupLabel` del escritorio), con su ayuda a mano si la tiene y, al lado, lo que se hace con el grupo. */
export function GroupLabel({ label, help, action }: { label: string; help?: string; action?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <View style={styles.row}>
        <T style={styles.label}>{label.toUpperCase()}</T>
        {help && (
          <HelpButton label={label} open={open} onPress={() => setOpen((v) => !v)} />
        )}
        {action}
      </View>
      {open && help && <InfoText>{help}</InfoText>}
    </View>
  );
}

/** Un texto chico de ayuda o de aviso. */
export function InfoText({ children }: { children: ReactNode }) {
  return <T style={styles.info}>{children}</T>;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 14, paddingBottom: 8 },
  label: { fontSize: 10.5, letterSpacing: 0.6, color: colors.inkFaint },
  info: { fontSize: 12, lineHeight: 18, color: colors.inkMuted, paddingTop: 4 },
});
