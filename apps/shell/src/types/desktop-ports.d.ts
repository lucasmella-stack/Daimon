// Los pone la ventana de escritorio antes de cargar la página (`ports_script` en main.rs).

declare global {
  interface DaimonPorts {
    host?: number;
    python?: number;
    tts?: number;
    whisper?: number;
    llm?: number;
    mismemViewer?: number;
    dControl?: number;
  }

  interface Window {
    __DAIMON_PORTS__?: DaimonPorts;
  }
}

export {};
