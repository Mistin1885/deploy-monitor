import { Button, Menu, Stack, useMatches } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { ICONS } from "@/lib/icons";

export function ExecuteMenu({
  disabled,
  children,
}: {
  disabled: boolean;
  children: ReactNode;
}) {
  const width = useMatches({
    base: "target",
    xs: 250,
  });
  return (
    <Menu position="bottom-start" offset={16} disabled={disabled} width={width}>
      <Menu.Target>
        <Button
          leftSection={<ICONS.Execution size="1rem" />}
          rightSection={<ChevronDown size="1rem" />}
          disabled={disabled}
          w={{ base: "100%", sm: "fit-content" }}
        >
          Execute
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Stack gap="xs" p="sm">
          {children}
        </Stack>
      </Menu.Dropdown>
    </Menu>
  );
}
