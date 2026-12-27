import { useMemo, type ComponentProps } from 'react';

import { teamOption, useTeamSelection } from '../../app/teamChoice';
import { useModelTags } from '../../hooks/useModelTags';
import { useProviderConnections } from '../../hooks/useProviderConnections';
import { ModelSelect } from '../editor/ModelSelect';

type ModelSelectProps = ComponentProps<typeof ModelSelect>;

/**
 * El selector de modelo del chat en modo Work: el mismo de siempre, más el
 * Equipo (Arquitecto → Peón). La elección es la misma que la del Editor: el
 * trabajo que lanza el chat la lee de ahí (`teamChoiceFor`). Vive aparte para
 * que el chat común no lea las etiquetas en cada montaje.
 */
export function WorkModelSelect(props: Omit<ModelSelectProps, 'team' | 'teamSelected' | 'onSelectTeam' | 'onOpen'>) {
  const modelTags = useModelTags();
  const connections = useProviderConnections();
  const [teamSelected, selectTeam] = useTeamSelection();
  const team = useMemo(
    () => teamOption(modelTags.tags, connections, modelTags.error),
    [modelTags.tags, modelTags.error, connections],
  );
  return (
    <ModelSelect
      {...props}
      team={team}
      teamSelected={teamSelected}
      onSelectTeam={selectTeam}
      onOpen={modelTags.refresh}
    />
  );
}
