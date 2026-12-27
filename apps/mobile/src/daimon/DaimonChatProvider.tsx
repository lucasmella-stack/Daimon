import { createContext, useContext, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";

import { useDaimonChat, type DaimonChat } from "./useDaimonChat";

interface DaimonChatContext {
  chat: DaimonChat;
  /** Lo que se está escribiendo: sigue ahí al ir a Bots y volver. */
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
}

const Context = createContext<DaimonChatContext | null>(null);

/**
 * La charla de Daimon vive arriba de las pestañas, no en la pantalla: la barra de abajo cambia de
 * pantalla con `Slot`, que desmonta la anterior, y se perdían el borrador y lo que estaba llegando.
 */
export function DaimonChatProvider({ children }: { children: ReactNode }) {
  const chat = useDaimonChat();
  const [draft, setDraft] = useState("");
  const value = useMemo(() => ({ chat, draft, setDraft }), [chat, draft]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useDaimonChatContext(): DaimonChatContext {
  const value = useContext(Context);
  if (!value) throw new Error("useDaimonChatContext va adentro de DaimonChatProvider");
  return value;
}
