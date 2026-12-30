import { useNavigationAccess } from "@/components/permissions/navigation-access";
import { ICONS } from "@/lib/icons";
import { usableResourcePath } from "@/lib/utils";
import { Button, Divider, ScrollArea, Stack, Text } from "@mantine/core";
import { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";

const navigationOrder = ["Server", "Stack", "Volume", "Image", "Backup", "Procedure", "Action"] as const;

const Sidebar = ({ close }: { close: () => void }) => {
  const access = useNavigationAccess();
  const visibleResources = navigationOrder.filter(type => access.visible(type === "Backup" ? "/backup" : type === "Image" ? "/images" : type === "Volume" ? "/volumes" : `/${usableResourcePath(type)}`));
  const location = useLocation().pathname;
  const linkProps = { location, close };
  return (
    <Stack justify="space-between" gap="md" h="96%" m="xl" mt="24" mr="md">
      {/* TOP AREA (scrolling) */}
      <ScrollArea>
        <Stack gap="0.15rem" mr="md">
          {access.visible("/") && (
          <SidebarLink
            label="Dashboard"
            icon={<ICONS.Dashboard size="1rem" />}
            to="/"
            {...linkProps}
          />
          )}
          {access.visible("/containers") && (
          <SidebarLink
            label="Containers"
            icon={<ICONS.Container size="1rem" />}
            to="/containers"
            {...linkProps}
          />
          )}
          {access.visible("/terminals") && (
          <SidebarLink
            label="Terminals"
            icon={<ICONS.Terminal size="1rem" />}
            to="/terminals"
            {...linkProps}
          />
          )}

          {visibleResources.length > 0 && (
          <Divider
            label={
              <Text opacity={0.7} size="sm">
                Resources
              </Text>
            }
            my="0.1rem"
          />
          )}

          {visibleResources.map((type) => {
            const Icon = ICONS[type];
            return (
              <SidebarLink
                key={type}
                label={type === "Backup" ? "Backup" : type === "Stack" ? "Deployments" : type + "s"}
                icon={<Icon size="1rem" />}
                to={type === "Backup" ? "/backup" : type === "Image" ? "/images" : type === "Volume" ? "/volumes" : `/${usableResourcePath(type)}`}
                {...linkProps}
              />
            );
          })}

          {(access.visible("/alerts") || access.visible("/updates")) && (
          <Divider
            label={
              <Text opacity={0.7} size="sm">
                Notifications
              </Text>
            }
            my="0.1rem"
          />
          )}

          {access.visible("/alerts") && (
          <SidebarLink
            label="Alerts"
            icon={<ICONS.Alert size="1rem" />}
            to="/alerts"
            {...linkProps}
          />
          )}
          {access.visible("/updates") && (
          <SidebarLink
            label="Updates"
            icon={<ICONS.Update size="1rem" />}
            to="/updates"
            {...linkProps}
          />
          )}

          {(access.visible("/schedules") || access.visible("/settings")) && <Divider my="xs" />}

          {access.visible("/schedules") && (
          <SidebarLink
            label="Schedules"
            icon={<ICONS.Schedule size="1rem" />}
            to="/schedules"
            {...linkProps}
          />
          )}
          {access.visible("/settings") && (
          <SidebarLink
            label="Settings"
            icon={<ICONS.Settings size="1rem" />}
            to="/settings"
            {...linkProps}
          />
          )}
        </Stack>
      </ScrollArea>

      {/* BOTTOM AREA */}
      <Stack gap="lg">
        {/* <Button
          onClick={() => nav("/devices")}
          leftSection={<Server size="1rem" />}
          style={{ justifySelf: "flex-end" }}
          fullWidth
        >
          Devices
        </Button> */}
      </Stack>
    </Stack>
  );
};

const SidebarLink = ({
  label,
  icon,
  to,
  location,
  close,
}: {
  label: string;
  icon: ReactNode;
  to: string;
  location: string;
  close: () => void;
}) => {
  return (
    <Button
      variant={
        (to === "/" ? location === "/" : location.startsWith(to))
          ? "default"
          : "subtle"
      }
      component={Link}
      to={to}
      onClick={close}
      leftSection={icon}
      justify="flex-start"
      fullWidth
    >
      {label}
    </Button>
  );
};

export default Sidebar;
