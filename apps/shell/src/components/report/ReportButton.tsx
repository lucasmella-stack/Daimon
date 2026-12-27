import { useEffect, useRef, useState } from "react";
import { IconTool } from "@tabler/icons-react";
import {
  canSendReport,
  prepareReport,
  REPORT_MAX_CHARS,
  reportDetails,
  reportIssueUrl,
  sendReport,
  systemName,
  type Report,
  type ReportKind,
  type ReportResult,
} from "@daimon/core";

import { openWebLink } from "../../app/externalBrowser";
import { isTauriRuntime } from "../../app/tauriRuntime";
import { Modal } from "../ui/Modal";
import { Button, FOCUS_RING } from "../ui/panel";
import { Segmented } from "../ui/Segmented";

const KINDS: { value: ReportKind; label: string }[] = [
  { value: "falla", label: "Algo no anda" },
  { value: "idea", label: "Una idea" },
];

/** La versión instalada; en el navegador no hay una y se dice eso. */
function useAppVersion(open: boolean): string {
  const [version, setVersion] = useState(isTauriRuntime() ? "" : "en el navegador");
  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    import("@tauri-apps/api/app")
      .then(({ getVersion }) => getVersion())
      .then(setVersion)
      .catch((error: unknown) => console.warn("No se pudo leer la versión para el reporte", error));
  }, [open]);
  return version;
}

/**
 * La llavecita del pie de la barra: contar qué falla sin tener cuenta de GitHub. Se ve lo mismo que se manda,
 * ya tapado, porque queda publicado. Si el servicio no contesta, el mismo texto se abre en GitHub.
 */
export function ReportButton() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ReportKind>("falla");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<ReportResult | null>(null);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const version = useAppVersion(open);

  const report: Report = { kind, text, app: "escritorio", version, system: systemName(navigator.userAgent) };
  const shown = prepareReport(report);
  const hidden = shown.text !== text.trim();

  const show = () => {
    setResult(null);
    setOpen(true);
  };

  const send = async () => {
    if (sending || !canSendReport(text)) return;
    setSending(true);
    const next = await sendReport(report);
    setSending(false);
    setResult(next);
    // Lo mandado se borra; lo que no salió queda escrito para probar de nuevo.
    if (next.ok) setText("");
  };

  return (
    <>
      <button
        type="button"
        onClick={show}
        aria-label="Contar un problema"
        title="Contar un problema"
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-ink-faint transition hover:bg-edge hover:text-ink-soft ${FOCUS_RING}`}
      >
        <IconTool size={18} stroke={1.75} />
      </button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Contanos qué pasó"
        size="sm"
        initialFocusRef={field}
        footer={
          result?.ok ? (
            <>
              {result.url && <Button onClick={() => openWebLink(result.url!)}>Verlo</Button>}
              <Button onClick={() => setOpen(false)}>Listo</Button>
            </>
          ) : (
            <>
              {result && <Button onClick={() => openWebLink(reportIssueUrl(report))}>Abrirlo en GitHub</Button>}
              <Button variant="primary" onClick={() => void send()} disabled={sending || !canSendReport(text)}>
                {sending ? "Mandando…" : "Mandar"}
              </Button>
            </>
          )
        }
      >
        {result?.ok ? (
          <p role="status" className="text-sm text-ink-soft">
            Llegó. Gracias: lo leemos y te queda el seguimiento en GitHub.
          </p>
        ) : (
          <div className="space-y-3">
            <Segmented value={kind} options={KINDS} onChange={setKind} aria-label="Qué es" size="sm" />
            <textarea
              ref={field}
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={6}
              maxLength={REPORT_MAX_CHARS}
              aria-label="Qué pasó"
              placeholder={kind === "falla" ? "Qué hiciste, qué esperabas y qué pasó" : "Qué te gustaría que haga"}
              className={`w-full resize-none rounded-lg bg-field px-3 py-2 text-sm text-ink placeholder:text-ink-faint ${FOCUS_RING}`}
            />
            {hidden && (
              <div className="text-xs text-ink-muted">
                <p>Tapamos algo que parecía privado. Sale así:</p>
                <p data-testid="report-shown" className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words text-ink-soft">
                  {shown.text}
                </p>
              </div>
            )}
            <p className="text-xs text-ink-faint">
              Queda a la vista de todos en GitHub, junto con: {reportDetails(shown)}. Tus charlas y archivos no se mandan.
            </p>
            {result && !result.ok && (
              <p role="alert" className="text-xs text-rose-300">
                {result.reason}
              </p>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
