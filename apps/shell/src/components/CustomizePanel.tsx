import { GroupStyleContext } from './ui/groupStyle';
import { Page } from './ui/panel';
import { ModulesSection } from './kernel/ModulesSection';

/**
 * Módulos: los módulos del Cerebro, por tema. Hasta el 21/11/2026 debajo había un «Marketplace»
 * con 14 plugins escritos a mano cuyo «Obtener» no instalaba nada (anotaba el nombre en el
 * navegador y mostraba «Instalado ✓»). Se sacó: vuelve cuando haya algo que instalar de verdad.
 *
 * El botón «Módulo nuevo» de la cabecera se fue el 28/11: ahora es el «+» de cada grupo.
 */
export function CustomizePanel() {
  // Módulos vive en la sección del Cerebro: grupos sin tarjeta, sólo líneas.
  return (
    <GroupStyleContext.Provider value="flat">
      <Page>
        <ModulesSection />
      </Page>
    </GroupStyleContext.Provider>
  );
}
