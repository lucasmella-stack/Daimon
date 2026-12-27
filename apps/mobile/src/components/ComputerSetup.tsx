import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";

import { placeOptions, type ComputerPlaces, type ComputerStatus } from "../bots/botComputer";
import { botComputerClient } from "../bots/client";
import { colors, radius } from "../theme";
import { HelpTitle } from "./HelpHint";
import { T } from "./ui";

/**
 * La computadora de un bot cuando no está encendida: elegir dónde vive y crearla, esperar a que se arme,
 * o encenderla. Los lugares son esta PC y los servidores que ya se agregaron ahí.
 */
export function ComputerSetup({ botId, status, onChange }: { botId: string; status: ComputerStatus; onChange: (next: ComputerStatus) => void }) {
  const [places, setPlaces] = useState<ComputerPlaces | null>(null);
  const [place, setPlace] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Sin Docker en la PC todavía puede vivir en un servidor: los lugares se piden igual.
  const choosing = !status.exists && status.state !== "creando";
  useEffect(() => {
    if (!choosing) return;
    let alive = true;
    botComputerClient.places().then(
      (next) => {
        if (!alive) return;
        setPlaces(next);
        setPlace(placeOptions(next)[0]?.id ?? null);
      },
      (cause: unknown) => alive && setError(cause instanceof Error ? cause.message : String(cause)),
    );
    return () => {
      alive = false;
    };
  }, [choosing]);

  const act = async (action: () => Promise<ComputerStatus>) => {
    setWorking(true);
    setError(null);
    try {
      onChange(await action());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setWorking(false);
    }
  };

  const options = places ? placeOptions(places) : [];
  return (
    <ScrollView contentContainerStyle={styles.body}>
      {choosing && (
        <>
          <HelpTitle
            title="Dónde vive"
            help="Un escritorio propio para este bot, separado del tuyo. Los servidores se agregan en la PC, en Cerebro → Conexiones."
            style={styles.title}
          />
          {places && options.length === 0 && <T style={styles.text}>La PC no tiene Docker y no hay ningún servidor agregado.</T>}
          <View accessibilityRole="radiogroup" accessibilityLabel="Dónde vive">
            {options.map((option) => {
              const on = option.id === place;
              return (
                <Pressable
                  key={option.id ?? "pc"}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() => setPlace(option.id)}
                  style={[styles.option, on && { backgroundColor: colors.field }]}
                >
                  <T weight={on ? "medium" : "regular"} style={{ fontSize: 15, color: on ? colors.ink : colors.inkMuted }}>
                    {option.name}
                  </T>
                </Pressable>
              );
            })}
          </View>
          {options.length > 0 && <MainKey label={working ? "Creando" : "Crear su computadora"} disabled={working} onPress={() => void act(() => botComputerClient.create(botId, place))} />}
        </>
      )}
      {status.state === "creando" && <T style={styles.text}>Armándola… La primera vez tarda unos minutos.</T>}
      {status.state === "arrancando" && <T style={styles.text}>Arrancando…</T>}
      {status.state === "apagada" && (
        <>
          <T style={styles.text}>Está apagada.</T>
          <MainKey label={working ? "Encendiendo" : "Encender"} disabled={working} onPress={() => void act(() => botComputerClient.start(botId))} />
        </>
      )}
      {status.exists && status.state === "sin_docker" && <T style={styles.text}>La PC no tiene Docker andando.</T>}
      {status.state === "con_problemas" && <T style={styles.text}>No responde. Apagala y volvé a encenderla.</T>}
      {status.state === "con_problemas" && (
        <MainKey label="Apagar" disabled={working} onPress={() => void act(() => botComputerClient.stop(botId))} />
      )}
      {(error ?? status.error) && (
        <T accessibilityRole="alert" style={styles.error}>
          {error ?? status.error}
        </T>
      )}
    </ScrollView>
  );
}

function MainKey({ label, disabled, onPress }: { label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.main, (pressed || disabled) && { opacity: 0.5 }]}
    >
      <T weight="bold" style={{ fontSize: 15, color: colors.surface }}>
        {label}
      </T>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  body: { gap: 14, paddingHorizontal: 20, paddingVertical: 24 },
  title: { fontSize: 15, color: colors.ink },
  text: { fontSize: 14, lineHeight: 20, color: colors.inkMuted },
  option: { justifyContent: "center", minHeight: 46, paddingHorizontal: 14, borderRadius: radius.key },
  main: { alignItems: "center", paddingVertical: 12, borderRadius: radius.key, backgroundColor: colors.ink },
  error: { fontSize: 13, lineHeight: 19, color: colors.danger },
});
