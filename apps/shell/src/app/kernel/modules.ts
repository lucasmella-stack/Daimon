// Las reglas de los módulos viven en el core (el teléfono las usa igual).
// `modules.mirror.test.ts` ata `MAX_MANUAL_CHARS` al número del host.
export { isModuleEnabled, isPromptModule, MAX_MANUAL_CHARS, moduleLabel, parseKeywords, tokenLabel } from "@daimon/core";
