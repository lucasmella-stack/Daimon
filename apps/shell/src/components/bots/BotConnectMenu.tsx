import { useRef, useState } from "react";
import { IconPlug } from "@tabler/icons-react";

import type { Bot, BotChanges } from "../../app/botsApi";
import { MailProviderLogo } from "../settings/MailProviderLogo";
import { Popover } from "../ui/Popover";
import { BotBarButton, BotBarConnect } from "./BotBar";
import { BotMailPicker, cuentasDelBot } from "./BotMailPicker";
import { BotMcpPicker, ServiceLogo } from "./BotMcpPicker";

/** Cuántos logos entran en el botón. */
const MAX_LOGOS = 3;

/**
 * «Conectar»: un solo botón para todo lo que un bot usa de afuera —correo, apps y
 * servidores MCP—, con los logos de lo que ya tiene. Es el mismo nombre que en el teléfono.
 */
export function BotConnectMenu({ bot, onChange }: { bot: Bot; onChange: (changes: BotChanges) => Promise<string | null> }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const mails = cuentasDelBot(bot);
  const servers = bot.mcp_servers ?? [];
  const count = mails.length + servers.length;
  const logos = [
    ...mails.map((email) => <MailProviderLogo key={email} email={email} size={14} />),
    // Los de la misma marca (dos cuentas de YouTube) se ven una vez.
    ...[...new Set(servers.map((id) => id.split("--")[0] ?? id))].map((id) => <ServiceLogo key={id} id={id} />),
  ].slice(0, MAX_LOGOS);

  return (
    <div className="relative flex min-w-0 items-center">
      <BotBarButton
        ref={triggerRef}
        label="Conectar"
        empty={count === 0}
        open={open}
        onClick={() => setOpen(!open)}
        ariaLabel={`Conectar ${bot.name}: ${count === 0 ? "nada" : count === 1 ? "1 conexión" : `${count} conexiones`}`}
        icon={count === 0 ? <IconPlug size={14} className="opacity-70" /> : logos}
      />
      <Popover open={open} onOpenChange={setOpen} anchorRef={triggerRef} placement="bottom-end" role="dialog" aria-label={`Conectar ${bot.name}`}>
        <div className="w-[min(20rem,calc(100vw-1rem))] p-1">
          <BotMailPicker bot={bot} onChange={(accounts) => onChange({ mail_accounts: accounts })} />
          <BotMcpPicker bot={bot} onChange={(next) => onChange({ mcp_servers: next })} />
          <BotBarConnect onDone={() => setOpen(false)} />
        </div>
      </Popover>
    </div>
  );
}
