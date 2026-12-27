import { StyleSheet } from "react-native";

import { T } from "../../components/ui";
import { colors } from "../../theme";

/**
 * En la vista web de desarrollo no hay puerta del teléfono (Metro le habla directo al host), así que
 * misMEM no se abre acá: en la PC está en el Cerebro del escritorio y en el teléfono, por la puerta.
 */
export function MismemView() {
  return <T style={styles.notice}>misMEM se abre en el teléfono emparejado con la PC (por su puerta). En la PC, está en el Cerebro del escritorio.</T>;
}

const styles = StyleSheet.create({
  notice: { fontSize: 14, lineHeight: 21, color: colors.inkMuted, padding: 20 },
});
