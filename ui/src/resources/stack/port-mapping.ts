import { parseDocument } from "yaml";

export interface PortRow { service: string; target: number; protocol: string; published?: number; hostIp?: string; variables: string[]; source: string }
export interface PortScan { ports: PortRow[]; warnings: string[] }
const number = (v: unknown): number | undefined => /^\d+$/.test(String(v)) && Number(v) > 0 && Number(v) <= 65535 ? Number(v) : undefined;
export const portKey = (p: Pick<PortRow, "service" | "target" | "protocol">) => `${p.service}/${p.target}/${p.protocol}`;

// Preview only: Docker Compose remains authoritative at deployment time.
export function scanPorts(contents: string, environment = ""): PortScan {
  const ports: PortRow[] = [], warnings: string[] = [];
  const values: Record<string, string> = {};
  for (const line of environment.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) values[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  const document = parseDocument(contents);
  if (document.errors.length || document.warnings.length) return { ports, warnings: ["Unsupported Compose syntax or tags. Fix the source file before setting overrides."] };
  let parsed: any;
  try { parsed = document.toJS({ maxAliasCount: 100 }); } catch { return { ports, warnings: ["Too many YAML aliases. Simplify the Compose file before setting overrides."] }; }
  if (!parsed?.services || typeof parsed.services !== 'object') return { ports, warnings: ["No services found. Provide a valid Compose file first."] };
  if (parsed.include) return { ports, warnings: ["Compose uses include. Edit ports in the source files; merged settings cannot be previewed here."] };
  for (const [service, spec] of Object.entries<any>(parsed.services)) {
    if (!spec || typeof spec !== 'object') continue;
    if (spec.extends || spec.network_mode) { warnings.push(`${service} uses extends or network_mode. Configure its ports in Compose.`); continue; }
    if (spec.ports != null && !Array.isArray(spec.ports)) { warnings.push(`${service}: ports must be a list.`); continue; }
    for (const raw of spec.ports ?? []) {
      const source = typeof raw === 'object' ? JSON.stringify(raw) : String(raw);
      const variables = [...new Set(Array.from(source.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)[^}]*\}|\$([A-Za-z_][A-Za-z0-9_]*)/g), m => m[1] || m[2]))];
      let unresolved = false;
      const resolve = (value: unknown) => String(value ?? '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:-|-)([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_all, key, op, fallback, simple) => {
        const v = values[key || simple];
        if (v !== undefined && (v !== '' || op !== ':-')) return v;
        if (op) return fallback;
        unresolved = true; return '';
      });
      let target: number | undefined, published: number | undefined, protocol = 'tcp', hostIp: string | undefined;
      let invalid = false;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        target = number(resolve(raw.target)); published = raw.published == null ? undefined : number(resolve(raw.published));
        protocol = resolve(raw.protocol || 'tcp'); hostIp = raw.host_ip ? resolve(raw.host_ip) : undefined;
        invalid = raw.published != null && !published;
      } else if (typeof raw === 'string') {
        const resolved = resolve(raw);
        const parts = resolved.split('/');
        protocol = parts[1] || 'tcp';
        const address = parts[0];
        // Bracketed IPv6 is allowed; unbracketed IPv6 is intentionally rejected.
        const m = address.match(/^(?:\[([^\]]+)\]:|([^:]+):)?(\d+):(\d+)$/);
        if (m) { hostIp = m[1] || m[2] || undefined; published = number(m[3]); target = number(m[4]); invalid = !published; }
        else if (/^\d+$/.test(address)) target = number(address);
        else invalid = true;
        if (parts.length > 2) invalid = true;
      } else invalid = true;
      if (unresolved || invalid || !target || !['tcp', 'udp'].includes(protocol) || source.includes('$$') || (hostIp && /[\s$]/.test(hostIp))) {
        warnings.push(`${service}: ${source} cannot be resolved (variable, range or unsupported format). Set the missing Environment values or edit Compose.`); continue;
      }
      ports.push({ service, target, published, protocol, hostIp, variables, source });
    }
  }
  const counts = new Map<string, number>();
  for (const p of ports) counts.set(portKey(p), (counts.get(portKey(p)) || 0) + 1);
  if ([...counts.values()].some(n => n > 1)) warnings.push('Duplicate container port/protocol pairs. Edit them in Compose; ambiguous ports cannot be overridden.');
  return { ports: ports.filter(p => counts.get(portKey(p)) === 1), warnings };
}

export function portUrl(host: string, published: number, target: number): string | undefined {
  if (!host || /[\s/@?#]/.test(host)) return;
  const normalized = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  try { const url = new URL(`${target === 443 ? 'https' : 'http'}://${normalized}:${published}`); return url.href; } catch { return; }
}

// Use live bindings, never an override which has only been saved for the next deploy.
export function livePortLinks(services: { service: string; container?: {
  state: string; ports?: { PublicPort?: number; PrivatePort?: number; Type?: string; IP?: string }[];
} }[], host: string) {
  return services.flatMap(service => {
    if (service.container?.state !== 'running') return [];
    const seen = new Set<string>();
    return (service.container.ports ?? []).flatMap(port => {
      if (port.Type !== 'tcp' || !number(port.PublicPort) || !number(port.PrivatePort)) return [];
      const url = portUrl(host, port.PublicPort!, port.PrivatePort!);
      if (!url || seen.has(url)) return [];
      seen.add(url);
      return [{ service: service.service, port: port.PublicPort!, url,
        localOnly: port.IP === '127.0.0.1' || port.IP === '::1' }];
    });
  });
}
