export type ScopedAccount = {
  username: string;
  domain: string;
  label?: string;
  creator?: string | null;
  can_write: boolean;
  groups?: { id: string; name: string; can_write: boolean }[];
};

export function gitOptions(
  accounts: ScopedAccount[],
  domain: string,
  owner?: string | null,
) {
  return accounts
    .flatMap((a) => {
      if (a.domain !== domain) return [];
      const grants = (a.groups ?? []).filter(
        (g) => owner === undefined || g.id === owner,
      );
      if (owner !== undefined && !grants.length) return [];
      const group = grants.map((g) => g.name).join(", ");
      const identity = a.creator
        ? [a.label, "@" + a.creator, "#" + a.username.slice(-8)]
        : [a.username];
      const write =
        owner === undefined ? a.can_write : grants.some((g) => g.can_write);
      return [
        {
          value: a.username,
          label: [...identity, group, write ? "Read and write" : "Read only"]
            .filter(Boolean)
            .join(" · "),
        },
      ];
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}
