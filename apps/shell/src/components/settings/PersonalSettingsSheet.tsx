import { useEffect, useState, type ReactNode } from 'react';

import {
  COMPANION_ACT_LEVEL_OPTIONS,
  COMPANION_REPLY_OPTIONS,
  DEFAULT_COMPANION_ACT_LEVEL,
  DEFAULT_COMPANION_REPLY,
} from '../../app/companion';
import type { ProactiveThoughtType } from '../../app/proactive';
import { nearestFontScale, stepFontScale } from '../../app/fontScale';
import { skinForTheme } from '../../app/skin';
import type { DaimonSettings, PendingTask } from '../../app/settingsTypes';
import { Modal } from '../ui/Modal';
import { GroupStyleContext } from '../ui/groupStyle';
import { Button, FOCUS_RING, Group, RadioRow, Row, Stepper } from '../ui/panel';
import { Switch } from '../ui/Switch';
import { AccountSection, type AccountApi } from './AccountSection';
import { AudioCachePanel } from './AudioCachePanel';
import { IdeasSection } from './IdeasSection';
import { IdentitySection } from './IdentitySection';
import { PendingTasksSection } from './PendingTasksSection';
import { ProactiveSection } from './ProactiveSection';
import { ProfileInterview, type InterviewListening } from './ProfileInterview';
import { ProfileSection } from './ProfileSection';
import { useShortcutsState } from '../../hooks/useShortcutsState';
import { RadarSection } from './RadarSection';
import { SETTINGS_STEPS, type SettingsStep } from './settingsSteps';
import { ThinkWith, type Thinks } from './ThinkWith';
import { ShortcutsSection } from './ShortcutsSection';
import { ThemeSection } from './ThemeSection';
import { WeekSection } from './WeekSection';
import { WorkPermissionSection } from './WorkPermissionSection';
import { CharacterSection, InterfaceColorSection } from './VisualRigSection';
import { BargeInRow, PrivateSpeechSection, VoicePreviewSection } from './VoicePreviewSection';

interface PersonalSettingsSheetProps {
  open: boolean;
  settings: DaimonSettings;
  onUpdateSettings: (settings: DaimonSettings) => void;
  uiHue: number | null;
  onUiHueChange: (hue: number | null) => void;
  voiceId: string;
  voiceLabel?: string;
  onPreviewVoice?: () => void;
  onPregenerate: (text: string) => void;
  onClose: () => void;
  /** Tus datos de cuenta; los complementos viven en Kernel. */
  account: AccountApi;
  /** Lo que Daimon hace por su cuenta: las tareas que propuso y el disparo de prueba. */
  proactive: {
    pendingTasks: PendingTask[];
    onAcceptTask: (id: string) => void;
    onCompleteTask: (id: string) => void;
    onClearTasks: () => void;
    onTrigger: (type: ProactiveThoughtType) => void;
  };
  /**
   * El primer arranque (etapa 4 del recorrido): los cinco pasos en orden, con Siguiente y
   * Atrás, "Listo" al final y "Saltar por ahora" en cualquiera. Cerrar es saltar.
   */
  guided?: {
    /** `cloud`: eligió pensar con la nube, y le falta poner su clave. */
    onFinish: (thinks: { cloud: boolean }) => void;
  };
  /** "Daimon pregunta" (paso Vos): la voz para preguntar y escuchar, y el modelo local para resumir. */
  interview?: {
    speak?: (text: string) => void;
    listening?: InterviewListening;
    localModel: string | null;
  };
}

/**
 * Ajustes: un recorrido de cinco pasos, siempre en el mismo orden
 * (`SETTINGS_STEPS`). Primero tu compañero, después vos, cómo te habla, lo que
 * hace por su cuenta y la app. Acá se entra directo a cualquiera.
 *
 * Todo lo del stack (modelos, proveedores, servicios, ruteo) vive en el
 * Cerebro: son decisiones de la máquina, no tuyas.
 */
export function PersonalSettingsSheet({
  open,
  settings,
  onUpdateSettings,
  uiHue,
  onUiHueChange,
  voiceId,
  voiceLabel,
  onPreviewVoice,
  onPregenerate,
  onClose,
  account,
  proactive,
  interview,
  guided,
}: PersonalSettingsSheetProps) {
  const [interviewing, setInterviewing] = useState(false);
  const keys = useShortcutsState();
  const profileHasText = Object.values(settings.profile.entries).some((entry) => entry.text.trim().length > 0);
  const [step, setStep] = useState<SettingsStep>('companion');
  const [thinks, setThinks] = useState<Thinks | null>(null);
  // «Listo» acepta lo que se ve elegido (Nube, de entrada); saltar sólo cuenta lo que se tocó.
  const finish = () => guided?.onFinish({ cloud: thinks !== 'pc' });
  const skip = () => guided?.onFinish({ cloud: thinks === 'cloud' });

  useEffect(() => {
    if (!open) {
      setInterviewing(false);
    }
  }, [open]);

  const reply = settings.companionReply ?? DEFAULT_COMPANION_REPLY;

  const steps: Record<SettingsStep, ReactNode> = {
    companion: (
      <div className="space-y-6">
        <IdentitySection settings={settings} onUpdateSettings={onUpdateSettings} />
        {guided && <ThinkWith value={thinks} onChange={setThinks} />}
        <Group label="Aspecto">
          <CharacterSection
            eyeStyle={settings.eyeStyle}
            onEyeStyleChange={(eyeStyle) => onUpdateSettings({ ...settings, eyeStyle })}
            shellColor={settings.shellColor}
            onShellColorChange={(shellColor) => onUpdateSettings({ ...settings, shellColor })}
          />
          <Row title="Tamaño de letra" help="También con Ctrl + y Ctrl -. Ctrl 0 vuelve al normal.">
            <Stepper
              value={`${settings.fontScale}%`}
              decreaseLabel="Achicar la letra"
              increaseLabel="Agrandar la letra"
              onDecrease={() => onUpdateSettings({ ...settings, fontScale: stepFontScale(settings.fontScale, -1) })}
              onIncrease={() => onUpdateSettings({ ...settings, fontScale: stepFontScale(settings.fontScale, 1) })}
              edit={{
                value: settings.fontScale,
                label: "Tamaño de letra, en por ciento",
                onChange: (scale) => onUpdateSettings({ ...settings, fontScale: nearestFontScale(scale) }),
              }}
            />
          </Row>
        </Group>
        {onPreviewVoice && <VoicePreviewSection voiceLabel={voiceLabel ?? voiceId} onPreview={onPreviewVoice} />}
      </div>
    ),
    you: (
      <div className="space-y-6">
        <AccountSection account={account} />
        {interviewing ? (
          <ProfileInterview
            profile={settings.profile}
            // Sólo por escrito si se eligió que conteste escribiendo.
            speak={reply === 'voice' ? interview?.speak : undefined}
            listening={interview?.listening}
            localModel={interview?.localModel ?? null}
            keys={keys}
            onClose={() => setInterviewing(false)}
            onSave={(entries) => {
              onUpdateSettings({ ...settings, profile: { ...settings.profile, entries } });
              setInterviewing(false);
            }}
          />
        ) : (
          <>
            <div className="flex justify-end">
              <Button variant="secondary" onClick={() => setInterviewing(true)}>
                {profileHasText ? 'Que Daimon vuelva a preguntar' : 'Que Daimon me pregunte'}
              </Button>
            </div>
            <ProfileSection
              profile={settings.profile}
              onChange={(profile) => onUpdateSettings({ ...settings, profile })}
            />
          </>
        )}
        <PrivateSpeechSection
          checked={settings.cloudVoiceSpeaksPrivate === true}
          onChange={(value) => onUpdateSettings({ ...settings, cloudVoiceSpeaksPrivate: value })}
        />
      </div>
    ),
    talk: (
      <div className="space-y-6">
        {/* El mismo dato que pregunta el aviso al sacar a Daimon (`CompanionStartModal`). */}
        <Group label="Cómo te contesta" role="radiogroup">
          {COMPANION_REPLY_OPTIONS.map((option) => (
            <RadioRow
              key={option.value}
              label={option.label}
              selected={reply === option.value}
              onSelect={() => onUpdateSettings({ ...settings, companionReply: option.value })}
            />
          ))}
        </Group>
        {/* Fases 4–5 del acompañante: le señalás algo y le pedís que lo arregle. */}
        <Group label="Que arregle lo que le señalás">
          <Row
            title="Que use el mouse y el teclado"
            help="Le señalás algo y le pedís que lo arregle: lo hace en tu compu. La primera vez el sistema te pide permiso."
          >
            <Switch
              checked={settings.companionHands === true}
              onChange={(value) => onUpdateSettings({ ...settings, companionHands: value })}
              aria-label="Que use el mouse y el teclado"
            />
          </Row>
        </Group>
        {settings.companionHands === true && (
          <Group label="Cuánto pregunta antes de actuar" role="radiogroup">
            {COMPANION_ACT_LEVEL_OPTIONS.map((option) => (
              <RadioRow
                key={option.value}
                label={option.label}
                help={option.description}
                selected={(settings.companionActLevel ?? DEFAULT_COMPANION_ACT_LEVEL) === option.value}
                onSelect={() => onUpdateSettings({ ...settings, companionActLevel: option.value })}
              />
            ))}
          </Group>
        )}
        <Group label="Mientras habla">
          <BargeInRow
            checked={Boolean(settings.voiceBargeIn)}
            onChange={(value) => onUpdateSettings({ ...settings, voiceBargeIn: value })}
          />
        </Group>
        <Group label="Dónde aparece Daimon cuando le pedís ayuda" role="radiogroup">
          <RadioRow
            label="Abajo a la derecha"
            selected={(settings.helpCorner ?? 'bottom-right') === 'bottom-right'}
            onSelect={() => onUpdateSettings({ ...settings, helpCorner: 'bottom-right' })}
          />
          <RadioRow
            label="Abajo a la izquierda"
            selected={settings.helpCorner === 'bottom-left'}
            onSelect={() => onUpdateSettings({ ...settings, helpCorner: 'bottom-left' })}
          />
        </Group>
        <ShortcutsSection keys={keys} />
        <AudioCachePanel voiceId={voiceId} onPregenerate={onPregenerate} />
        {/* Es un sonido más; se muda con el radar cuando exista la sección de dispositivos. */}
        <Group label="Radar">
          <RadarSection settings={settings} onUpdateSettings={onUpdateSettings} />
        </Group>
      </div>
    ),
    // Sin etiqueta: el nombre del paso ya dice qué es.
    // Todo lo proactivo en un solo lugar: pensamientos, ideas y el horario en que calla.
    own: (
      <div className="space-y-6">
      <Group>
        <ProactiveSection
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          onTriggerProactive={proactive.onTrigger}
        />
      </Group>
      <IdeasSection />
      <WeekSection profile={settings.profile} onChange={(profile) => onUpdateSettings({ ...settings, profile })} />
      <Group>
        <PendingTasksSection
          pendingTasks={proactive.pendingTasks}
          onAcceptTask={proactive.onAcceptTask}
          onCompleteTask={proactive.onCompleteTask}
          onClearTasks={proactive.onClearTasks}
        />
        <WorkPermissionSection />
      </Group>
      </div>
    ),
    app: (
      <Group label="Apariencia">
        <InterfaceColorSection
          uiHue={uiHue}
          onUiHueChange={onUiHueChange}
          brandLocked={skinForTheme(settings.editorTheme) === 'auro'}
        />
        <ThemeSection settings={settings} onUpdateSettings={onUpdateSettings} />
      </Group>
    ),
  };

  return (
    <Modal
      open={open}
      title={guided ? 'Bienvenido a Daimon' : 'Ajustes'}
      variant="center"
      size="xl"
      bleed
      onClose={guided ? skip : onClose}
      closeOnOverlay={!guided}
      footer={guided ? <GuidedFooter step={step} onStep={setStep} onFinish={finish} onSkip={skip} /> : undefined}
    >
      {/* Los pasos a la izquierda (numerados sólo en el primer arranque); el elegido a la derecha. */}
      <div className="flex min-h-0 w-full flex-col sm:flex-row">
        <nav
          aria-label="Pasos de ajustes"
          className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-edge p-2 sm:w-72 sm:flex-col sm:overflow-x-visible sm:border-b-0 sm:border-r"
        >
          {SETTINGS_STEPS.map((item, index) => (
            <button
              key={item.id}
              type="button"
              aria-current={step === item.id ? 'step' : undefined}
              onClick={() => setStep(item.id)}
              className={`press flex shrink-0 items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-sm transition-colors ${FOCUS_RING} ${
                step === item.id ? 'keycap text-ink' : 'border-transparent text-ink-muted hover:bg-edge/60 hover:text-ink'
              }`}
            >
              {guided && (
                <span aria-hidden className="w-4 shrink-0 text-center text-xs tabular-nums text-ink-faint">
                  {index + 1}
                </span>
              )}
              {item.label}
            </button>
          ))}
        </nav>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto py-5 sm:px-3">
          {/* Ajustes ya es un contenedor: adentro, filas con divisorias, sin tarjetas. */}
          <GroupStyleContext.Provider value="flat">{steps[step]}</GroupStyleContext.Provider>
        </div>
      </div>
    </Modal>
  );
}

/** Los botones del primer arranque: "Paso N de 5", Atrás, Siguiente o Listo, y Saltar. */
function GuidedFooter({
  step,
  onStep,
  onFinish,
  onSkip,
}: {
  step: SettingsStep;
  onStep: (step: SettingsStep) => void;
  onFinish: () => void;
  onSkip: () => void;
}) {
  const index = SETTINGS_STEPS.findIndex((item) => item.id === step);
  const previous = SETTINGS_STEPS[index - 1];
  const next = SETTINGS_STEPS[index + 1];
  return (
    <div className="flex w-full items-center justify-between gap-3">
      <Button variant="ghost" onClick={onSkip}>
        Saltar por ahora
      </Button>
      <div className="flex items-center gap-3">
        <span className="text-xs tabular-nums text-ink-faint">
          Paso {index + 1} de {SETTINGS_STEPS.length}
        </span>
        {previous && (
          <Button variant="ghost" onClick={() => onStep(previous.id)}>
            Atrás
          </Button>
        )}
        {next ? (
          <Button variant="primary" onClick={() => onStep(next.id)}>
            Siguiente
          </Button>
        ) : (
          <Button variant="primary" onClick={onFinish}>
            Listo
          </Button>
        )}
      </div>
    </div>
  );
}
