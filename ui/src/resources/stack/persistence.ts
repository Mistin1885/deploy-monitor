import { parse } from "yaml";
export type SourceMount = {
  service: string;
  target: string;
  source: string;
  readonly: boolean;
  host_env: string;
  kind: string;
};
export function detect(files: string[]) {
  const services = new Set<string>(),
    mounts: SourceMount[] = [];
  let incomplete = false;
  for (const file of files) {
    try {
      const doc = parse(file, { maxAliasCount: 50, merge: true });
      for (const [service, entry] of Object.entries<any>(doc?.services ?? {})) {
        services.add(service);
        for (const value of entry?.volumes ?? []) {
          const [source, target, mode] =
            typeof value === "string"
              ? value.split(/:(?![^{}]*\})/)
              : [value?.source, value?.target, ""];
          if (
            typeof source !== "string" ||
            !source ||
            typeof target !== "string" ||
            !target.startsWith("/") ||
            value?.type === "tmpfs"
          )
            continue;
          const host_env =
            source.match(/^\$\{([A-Z_][A-Z0-9_]*)(?::?[-?][^}]*)?\}$/)?.[1] ??
            "";
          mounts.push({
            service,
            target,
            source,
            readonly:
              value?.read_only === true ||
              mode?.split(",").includes("ro") === true,
            host_env,
            kind: value?.type ?? (/^[./$]/.test(source) ? "bind" : "volume"),
          });
        }
      }
    } catch {
      incomplete = true;
    }
  }
  return { services: [...services], mounts, incomplete };
}
export type Check = {
  retained?: string[];
  mounts: {
    service: string;
    target: string;
    readonly: boolean;
    running: boolean;
    kind: string;
  }[];
  pending: boolean;
  missing: boolean;
};
export function assess(
  check: Check | undefined,
  source: ReturnType<typeof detect>,
) {
  if (check?.missing)
    return "A registered volume is missing. Verify the server path and disk before deploying.";
  if (check?.pending)
    return "Volume changes pending or mount mismatch. Review the source, then deploy and verify.";
  const live = check?.mounts.filter((m) => !m.readonly && m.running) ?? [];
  const absent = source.services.filter(
    (s) =>
      !live.some((m) => m.service === s) &&
      !source.mounts.some((m) => m.service === s && !m.readonly),
  );
  if (live.length && absent.length)
    return (
      "No writable storage detected for " +
      absent.join(", ") +
      ". Check whether these services store data."
    );
  if (live.length) return "";
  if (!check)
    return "Runtime storage could not be verified. Check the server connection and volume settings.";
  if (
    source.mounts.some((m) => !m.readonly) ||
    check.mounts.some((m) => !m.readonly)
  )
    return "Writable storage configured but no active writable mount verified. Check after deployment.";
  if (source.incomplete && !source.services.length)
    return "Compose could not be read. No active writable storage verified.";
  return "No writable persistent storage detected. Databases, uploads and local files may be lost when containers are recreated. Stateless services can ignore this warning.";
}
