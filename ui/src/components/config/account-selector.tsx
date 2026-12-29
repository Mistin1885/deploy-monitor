import { gitOptions, type ScopedAccount } from "./git-accounts";
import { access, useAccess } from "@/components/permissions/access-api";
import { useQuery } from "@tanstack/react-query";
import { useRead, useUser } from "@/lib/hooks";
import { ConfigItem } from "mogh_ui";
import { Select, SelectProps } from "@mantine/core";

export interface AccountSelectorProps extends Omit<SelectProps, "onSelect"> {
  disabled: boolean;
  type: "Server" | "Builder" | "None";
  id?: string;
  ownerGroup?: string | null;
  accountType: "git" | "docker";
  provider: string;
  selected: string | undefined;
  onSelect: (id: string) => void;
  placeholder?: string;
  showLabel?: boolean;
}

export default function AccountSelector({
  disabled,
  type,
  id,
  accountType,
  ownerGroup,
  provider,
  selected,
  onSelect,
  placeholder,
  showLabel,
  ...selectProps
}: AccountSelectorProps) {
  const user = useUser().data;
  const active = useAccess().data?.active;
  const scoped = accountType === "git" && (!user?.admin || active);
  const permitted = useQuery({
    queryKey: ["group-git-accounts", user?._id?.$oid],
    queryFn: () => access<ScopedAccount[]>("git-accounts"),
    enabled: !!scoped && !!user,
    refetchInterval: 15000,
  });
  const [dbRequest, configRequest]:
    | ["ListGitProviderAccounts", "ListGitProvidersFromConfig"]
    | ["ListImageRegistryAccounts", "ListImageRegistriesFromConfig"] =
    accountType === "git"
      ? ["ListGitProviderAccounts", "ListGitProvidersFromConfig"]
      : ["ListImageRegistryAccounts", "ListImageRegistriesFromConfig"];
  const dbAccounts = useRead(
    dbRequest,
    {},
    { enabled: !!user?.admin && !scoped },
  ).data?.filter((account) => account.domain === provider);
  const configParams =
    type === "None" ? {} : { target: id ? { type, id } : undefined };
  const configProviders = useRead(configRequest, configParams, {
    enabled: !!user?.admin && !scoped,
  }).data?.filter((_provider) => _provider.domain === provider);

  const _accounts = new Set<string>();
  for (const account of user?.admin && !scoped ? (dbAccounts ?? []) : []) {
    if (account.username) {
      _accounts.add(account.username);
    }
  }
  for (const provider of user?.admin && !scoped
    ? (configProviders ?? [])
    : []) {
    for (const account of provider.accounts ?? []) {
      _accounts.add(account.username);
    }
  }
  const accounts = [..._accounts];
  accounts.sort();
  accounts.unshift("None");

  return (
    <Select
      label={showLabel && "Account"}
      value={selected || "None"}
      onChange={(value) => value && onSelect(value === "None" ? "" : value)}
      disabled={disabled || (!!scoped && ownerGroup === null)}
      data={
        scoped
          ? [
              { value: "None", label: "None" },
              ...gitOptions(permitted.data ?? [], provider, ownerGroup),
            ]
          : accounts
      }
      searchable={!!scoped}
      w={scoped ? { base: "100%", sm: 400 } : "fit-content"}
      maw="100%"
      placeholder="Select account"
      {...selectProps}
    />
  );
}

export function AccountSelectorConfig({
  description,
  ...props
}: { description?: string } & AccountSelectorProps) {
  return (
    <ConfigItem
      label="Account"
      description={
        description ?? "Select the account used to log in to the provider"
      }
    >
      <AccountSelector {...props} />
    </ConfigItem>
  );
}
