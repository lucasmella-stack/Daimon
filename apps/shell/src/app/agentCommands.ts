export type AgentCommandName =
  | "status"
  | "approve"
  | "reject"
  | "diff"
  | "finish"
  | "cleanup"
  | "cancel"
  | "artifacts"
  | "artifact";

export interface AgentInputCommand {
  name: AgentCommandName;
  argument: string;
}

export interface AgentAttachment {
  id: string;
  name: string;
  content_type: string;
  kind: "image" | "text";
  size: number;
  checksum: string;
}

/** Parse commands only when the whole editor input is a control command. */
export function parseAgentInputCommand(value: string): AgentInputCommand | null {
  const match = value.trim().match(/^\/(status|approve|reject|diff|finish|cleanup|cancel|artifacts|artifact)(?:\s+(.+))?$/i);
  if (!match?.[1]) return null;
  const name = match[1].toLowerCase() as AgentCommandName;
  const argument = (match[2] ?? "").trim();
  if (["status", "diff", "cleanup", "cancel", "artifacts"].includes(name) && argument) {
    return null;
  }
  if (["reject", "artifact"].includes(name) && !argument) return null;
  return { name, argument };
}
