import {
  ActionIcon,
  AppShell,
  Box,
  Burger,
  Button,
  Center,
  Group,
  SimpleGrid,
  Text,
  Tooltip,
} from "@mantine/core";
import { Link } from "react-router-dom";
import { ThemeToggle } from "mogh_ui";
import UserDropdown from "@/app/topbar/user-dropdown";
import TopbarUpdates from "@/app/topbar/updates";
import OmniSearch from "@/app/topbar/omni-search";
import WebsocketStatus from "@/app/topbar/websocket-status";
import { useRead } from "@/lib/hooks";
import { ICONS } from "@/lib/icons";
import TopbarLink from "./link";
import TopbarAlerts from "./alerts";
import KeyboardShortcuts from "./keyboard-shortcuts";

const Topbar = ({
  opened,
  toggle,
}: {
  opened: boolean;
  toggle: () => void;
}) => {
  const display = useRead("GetCoreInfo", {}, { refetchInterval: 30_000 }).data?.display_version;
  const version = useRead("GetVersion", {}, { refetchInterval: 30_000 }).data
    ?.version;
  return (
    <AppShell.Header
      renderRoot={(props) => (
        <SimpleGrid cols={{ base: 2, lg: 3 }} {...props} />
      )}
      style={(theme) => ({
        borderColor: theme.colors["accent-border"][1],
      })}
      bg="accent.1"
      pl={{ base: "xs", sm: "1.3rem" }}
      pr={{ base: "xs", sm: "2rem" }}
      py="0rem"
    >
      {/** LEFT AREA */}
      <Group gap="xs" wrap="nowrap" w="fit-content">
        <Burger aria-label="Toggle navigation" opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" />

        <ActionIcon
          variant="subtle"
          renderRoot={(props) => <Link to="/" {...props} />}
          size="lg"
          hiddenFrom="md"
          aria-label="Deploy Monitor"
        >
          <img src="/server.svg" width={32} height={32} style={{ display: "block", flexShrink: 0 }} alt="" />
        </ActionIcon>

        <Button
          variant="subtle"
          renderRoot={(props) => <Link to="/" {...props} />}
          leftSection={
            <img src="/server.svg" width={32} height={32} style={{ display: "block", flexShrink: 0 }} alt="" />
          }
          size="lg"
          px="xs"
          visibleFrom="md"
        >
          <Text component="span" fz="h2" fw={450} lh={1} style={{ whiteSpace: "nowrap" }}>Deploy Monitor</Text>
        </Button>
      </Group>

      {/** OMNI SEARCH */}
      <Center visibleFrom="lg">
        <OmniSearch />
      </Center>

      {/** RIGHT AREA */}
      <Group gap="0" style={{ justifySelf: "flex-end" }} wrap="nowrap">
        <Box hiddenFrom="lg">
          <OmniSearch />
        </Box>
        <TopbarLink to="/docs">API</TopbarLink>
        {(display || version) && (
          <TopbarLink to="/docs">
            v{display || version}
          </TopbarLink>
        )}
        <KeyboardShortcuts />
        <WebsocketStatus />
        <Tooltip label="Help (opens in a new tab)">
          <ActionIcon
            component="a"
            href="/help"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Help (opens in a new tab)"
            size="xl"
            variant="subtle"
            c="inherit"
          >
            <Center><ICONS.Unknown size="1.3rem" /></Center>
          </ActionIcon>
        </Tooltip>
        <TopbarAlerts />
        <TopbarUpdates />
        <ThemeToggle />
        <UserDropdown />
      </Group>
    </AppShell.Header>
  );
};

export default Topbar;
