/** Navigation is a projection of server-evaluated access, never an authorization gate. */
export type NavigationResource = {
  target: { type: string };
  permission: { level: string; specific: string[] };
};
export function navigationPaths(admin: boolean, resources: NavigationResource[], create: string[], pages: Record<string,string> = {}) {
  const paths = new Set<string>();
  if (admin || (pages.Dashboard && pages.Dashboard !== 'None')) paths.add('/');
  const readable = (type: string) => resources.some(r => r.target.type === type && r.permission.level !== 'None');
  const available = (type: string) => readable(type) || create.includes(type);
  for (const [type, path] of [['Server','/servers'],['Stack','/deployments'],['Procedure','/procedures'],['Action','/actions']]) {
    if (admin || available(type)) paths.add(path);
  }
  if (admin || (pages.Images && pages.Images !== 'None' && readable('Server'))) paths.add('/images');
  if (admin || (pages.Volumes && pages.Volumes !== 'None')) paths.add('/volumes');
  if (admin || (pages.Containers && pages.Containers !== 'None' && readable('Server'))) paths.add('/containers');
  if (admin || (pages.Terminals && pages.Terminals !== 'None' && resources.some(r => ['Server','Stack','Deployment','Swarm'].includes(r.target.type) && r.permission.level !== 'None' && r.permission.specific.includes('Terminal')))) paths.add('/terminals');
  if (admin || resources.some(r => r.permission.level !== 'None')) {
    paths.add('/alerts'); paths.add('/updates');
  }
  if (admin || readable('Procedure') || readable('Action')) paths.add('/schedules');
  if (admin || available('Alerter')) paths.add('/settings');
  return paths;
}
