import {StorageWarning} from "./volume-check";
import {DeploymentVolumes} from "@/pages/volumes";
import {usePageAccess} from "@/components/permissions/access-api";
import { useLocalStorage } from "@mantine/hooks";
import { useStack } from ".";
import { usePermissions, useRead } from "@/lib/hooks";
import { Types } from "komodo_client";
import { useMemo } from "react";
import { MobileFriendlyTabsSelector, TabNoContent } from "mogh_ui";
import { Tabs } from "@mantine/core";
import { ICONS } from "@/lib/icons";
import { stackStateIntention } from "@/lib/color";
import { useServer } from "@/resources/server";
import DeploymentHistory from "./history";
import StackConfig from "./config";
import StackInfo from "./info";
import StackServices from "./services";
import StackLog from "./log";
import TerminalSection from "@/components/terminal/section";
import DeploymentProgress from "./progress";

type StackTabsView = "Volumes" | "Config" | "Info" | "Services" | "Log" | "Terminals" | "History";

export default function StackTabs({ id }: { id: string }) {
  const [_view, setView] = useLocalStorage<StackTabsView>({
    key: `stack-${id}-tab-v2`,
    defaultValue: "Config",
  });
  const volumeAccess=usePageAccess("Volumes").canRead;
  const info = useStack(id)?.info;
  const { specificLogs, specificTerminal } = usePermissions({
    type: "Stack",
    id,
  });

  const services = useRead("ListStackServices", { stack: id }).data;

  const containerTerminalsDisabled =
    useServer(info?.server_id)?.info.container_terminals_disabled ?? false;

  const state = info?.state;
  const hideInfo = !info?.files_on_host && !info?.repo && !info?.linked_repo;
  const hideLogs =
    state === undefined ||
    state === Types.StackState.Unknown ||
    state === Types.StackState.Down ||
    !specificLogs;
  const terminalDisabled =
    !specificTerminal ||
    containerTerminalsDisabled ||
    // Not attached to swarm
    !!info?.swarm_id ||
    // All services are not running
    services?.every(
      (service) =>
        !service.container ||
        service.container.state !== Types.ContainerStateStatusEnum.Running,
    );

  const view =
    (_view === "Volumes" && !volumeAccess) || (_view === "Info" && hideInfo) ||
    (_view === "Terminals" && terminalDisabled) ||
    (_view === "Log" && hideLogs)
      ? "Config"
      : _view;

  const tabs = useMemo<TabNoContent[]>(
    () => [
      {
        value: "Config",
        icon: ICONS.Settings,
      },
      {
        value: "Info",
        hidden: hideInfo,
        icon: ICONS.Search,
      },
      {
        value: "Services",
        icon: ICONS.Service,
      },
      {
        value: "Log",
        disabled: hideLogs,
        icon: ICONS.Log,
      },
      {
        value: "Terminals",
        disabled: terminalDisabled,
        hidden: !specificTerminal,
        icon: ICONS.Terminal,
      },
      { value: "Volumes", icon: ICONS.Volume, hidden: !volumeAccess },
      { value: "History", icon: ICONS.History },
    ],
    [
      volumeAccess, hideInfo,
      specificLogs,
      hideLogs,
      specificTerminal,
      terminalDisabled,
    ],
  );

  const Selector = (
    <MobileFriendlyTabsSelector
      tabs={tabs}
      value={view}
      onValueChange={setView as any}
    />
  );

  const target: Types.TerminalTarget = useMemo(
    () => ({
      type: "Stack",
      params: {
        stack: id,
      },
    }),
    [id],
  );

  let View = Selector;
  switch (view) {
    case "Config":
      View = <StackConfig id={id} titleOther={Selector} />;
      break;
    case "Info":
      View = <StackInfo id={id} titleOther={Selector} />;
      break;
    case "Services":
      View = <StackServices id={id} titleOther={Selector} />;
      break;
    case "Log":
      View = <StackLog id={id} titleOther={Selector} />;
      break;
    case "Volumes":
      View = <DeploymentVolumes key={id} id={id} titleOther={Selector} />;
      break;
    case "History":
      View = <DeploymentHistory id={id} titleOther={Selector} />;
      break;
    case "Terminals":
      View = (
        <TerminalSection
          target={target}
          services={services?.map((s) => s.service)}
          titleOther={Selector}
        />
      );
      break;
  }

  return (
    <Tabs
      color={stackStateIntention(
        state,
        info?.services &&
          !info.services.every((service) => !service.update_available),
      )}
      value={view}
    >
      <DeploymentProgress id={id} />
      <StorageWarning id={id} review={volumeAccess && view!=="Volumes"?()=>setView("Volumes"):undefined} />
      {View}
    </Tabs>
  );
}
