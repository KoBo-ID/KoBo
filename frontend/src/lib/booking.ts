import { useQuery } from '@tanstack/react-query';

import { useSession } from './session';
import { useTRPC } from './trpc';

export function useLiveTenancyCount(): number {
  const trpc = useTRPC();
  const { me } = useSession();
  const query = useQuery({ ...trpc.booking.mine.queryOptions(), enabled: !!me });

  if (!me) {
    return 0;
  }

  return (query.data ?? []).filter((tenancy) => tenancy.derivedStatus !== 'vacant').length;
}
