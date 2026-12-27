import { useEffect } from "react";

import { skinForTheme } from "../../app/skin";
import { prefetchSkinFonts } from "../../app/themeFonts";
import { THEME_OPTIONS, UI_FONT_OPTIONS, type EditorThemeSetting, type UiFont } from "../../app/themes";
import type { DaimonSettings } from "../../app/settingsTypes";
import { Select, type SelectOption } from "../ui/Select";
import { FOCUS_RING, Row } from "../ui/panel";

const HOUR_CLASS = `w-16 rounded-lg bg-field px-2 py-1.5 text-sm text-ink ${FOCUS_RING}`;

const UNGROUPED_THEMES = THEME_OPTIONS.filter((o) => !o.group);
const MONOKAI_THEMES = THEME_OPTIONS.filter((o) => o.group === "Monokai Pro");

/**
 * Editor/UI theme selector (auto/claro/oscuro + filtros Monokai Pro), fuente de
 * la UI y horas de noche del modo auto. Va sin `Group` propio: el panel lo mete
 * dentro del grupo "Apariencia" del paso "La app", junto al color de la interfaz.
 */
export function ThemeSection({ settings, onUpdateSettings }: { settings: DaimonSettings; onUpdateSettings: (s: DaimonSettings) => void }) {
  // Con el selector a la vista, las fuentes de los skins se cargan en un momento
  // ocioso: elegir Auro ya no paga la carga en frío en el clic (ver themeFonts).
  useEffect(() => {
    void prefetchSkinFonts();
  }, []);
  return (
    <>
      <Row title="Tema" help="Automático de noche o un tema fijo.">
        <Select
          aria-label="Tema"
          value={settings.editorTheme}
          onChange={(editorTheme) => onUpdateSettings({ ...settings, editorTheme })}
          className="w-56"
          options={[
            { value: "auto", label: "Automático (oscuro de noche)" },
            ...UNGROUPED_THEMES.map((o) => ({ value: o.id, label: o.label })),
            ...MONOKAI_THEMES.map((o) => ({ value: o.id, label: o.label })),
          ] satisfies SelectOption<EditorThemeSetting>[]}
        />
      </Row>
      <Row
        title="Fuente"
        help={skinForTheme(settings.editorTheme) === "auro" ? "Auro trae la suya (Open Sauce)." : "Tipografía de la interfaz."}
      >
        <Select
          aria-label="Fuente"
          disabled={skinForTheme(settings.editorTheme) === "auro"}
          value={settings.uiFont}
          onChange={(uiFont) => onUpdateSettings({ ...settings, uiFont })}
          className="w-56"
          options={UI_FONT_OPTIONS.map((o) => ({ value: o.id, label: o.label })) satisfies SelectOption<UiFont>[]}
        />
      </Row>
      {settings.editorTheme === "auto" && (
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 text-xs text-ink-muted">
          noche desde
          <input
            type="number"
            aria-label="Hora de inicio de la noche"
            min={0}
            max={23}
            value={settings.nightStartHour}
            onChange={(e) => onUpdateSettings({ ...settings, nightStartHour: Number(e.target.value) })}
            className={HOUR_CLASS}
          />
          hasta
          <input
            type="number"
            aria-label="Hora de fin de la noche"
            min={0}
            max={23}
            value={settings.nightEndHour}
            onChange={(e) => onUpdateSettings({ ...settings, nightEndHour: Number(e.target.value) })}
            className={HOUR_CLASS}
          />
          hs
        </div>
      )}
    </>
  );
}
