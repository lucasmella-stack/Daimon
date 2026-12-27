// Joins the decision-side roster (host-rs /v1/spore/roster) with the
// injection-side artifacts on disk (host /v1/spores/knowledge), so the UI can
// show which knowledge spores are ready and which are still missing.

export interface RosterSpore {
  name: string;
  domain: string;
  keywords: string[];
}

export interface KnowledgeArtifact {
  name: string;
  file: string;
  size_bytes: number;
  modified_at: number;
}

export interface KnowledgeSporeStatus extends RosterSpore {
  /// Roster position — the `spore_index` that /v1/spore/confirm expects.
  index: number;
  /// The on-disk artifact, or null when the .spore is not downloaded yet.
  artifact: KnowledgeArtifact | null;
}

export function joinRoster(
  roster: RosterSpore[],
  artifacts: KnowledgeArtifact[],
): KnowledgeSporeStatus[] {
  const byName = new Map(artifacts.map((a) => [a.name, a]));
  return roster.map((spore, index) => ({
    ...spore,
    index,
    artifact: byName.get(spore.name) ?? null,
  }));
}

// Vive en el core: el Estado del Kernel del teléfono lo escribe igual.
export { formatSporeSize } from "@daimon/core";
