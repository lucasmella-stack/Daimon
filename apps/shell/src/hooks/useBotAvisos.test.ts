// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

import type { Bot } from "../app/botsApi";
import { opcionesDeAviso } from "../app/proactive";
import { useBotAvisos } from "./useBotAvisos";

const bot = (unread: number, over: Partial<Bot> = {}) => ({ id: "b1", name: "Ecobot", unread, last_message: "Listo", archived: false, ...over }) as Bot;

it("avisa lo nuevo de un bot, no lo que ya estaba ni lo que se está mirando", () => {
  const notify = vi.fn();
  const { rerender } = renderHook((props: { bots: Bot[]; available: boolean; openThread: string | null }) => useBotAvisos({ ...props, notify }), {
    initialProps: { bots: [] as Bot[], available: false, openThread: null as string | null },
  });
  rerender({ bots: [bot(3)], available: true, openThread: null });
  expect(notify).not.toHaveBeenCalled();
  rerender({ bots: [bot(4)], available: true, openThread: null });
  expect(notify).toHaveBeenCalledTimes(1);
  const aviso = notify.mock.calls[0]![0];
  expect(aviso).toMatchObject({ text: "Listo", bot: { id: "b1", name: "Ecobot" } });
  expect(opcionesDeAviso(aviso).map((o) => o.label)).toEqual(["Abrir", "Entendido"]);
  rerender({ bots: [bot(5)], available: true, openThread: "b1" });
  rerender({ bots: [bot(6, { notify: false })], available: true, openThread: null });
  expect(notify).toHaveBeenCalledTimes(1);
});
