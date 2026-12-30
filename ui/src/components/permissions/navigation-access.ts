import { useQuery } from '@tanstack/react-query';
import { useUser } from '@/lib/hooks';
import { access, useAccess } from './access-api';
import { navigationPaths, type NavigationResource } from './navigation-policy';

export function useNavigationAccess() {
  const user = useUser().data;
  const status = useAccess().data;
  const userId = user?._id?.$oid;
  const effective = useQuery({
    queryKey: ['effective-access', userId],
    queryFn: () => access<{resources: NavigationResource[]}>('effective', {user_id:userId}),
    enabled: !!userId && !!status?.active && !user?.admin,
    refetchInterval: 15000,
  });
  const resources = effective.data?.resources ?? [];
  const create = status?.groups.flatMap(g => {
    const owned = typeof g.owned === 'string' ? g.owned : g.owned?.level;
    return owned && owned !== 'None' ? g.create ?? [] : [];
  }) ?? [];
  const paths = navigationPaths(!!user?.admin, resources, create, status?.page_access);
  return {
    visible: (path: string) => (status?.active === false && path !== "/volumes" && path !== "/images" && path !== "/backup") || paths.has(path),
    alerters: resources.some(r => r.target.type === 'Alerter' && r.permission.level !== 'None') || create.includes('Alerter'),
    ready: !!user && !!status && (!status.active || !!user.admin || effective.isSuccess),
  };
}
