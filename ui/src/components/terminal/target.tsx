import { usePageAccess } from "@/components/permissions/access-api";
import { Text } from "@mantine/core";
import { komodo_client } from "@/lib/hooks";
import { TerminalCallbacks, Types } from "komodo_client";
import { useCallback } from "react";
import Terminal from ".";

export default function TargetTerminal({
  terminal,
  target,
  selected,
  _reconnect,
}: {
  terminal: string;
  target: Types.TerminalTarget;
  selected: boolean;
  _reconnect: boolean;
}) {
  const page = usePageAccess("Terminals");
  const makeWs = useCallback(
    (callbacks: TerminalCallbacks) => {
      return komodo_client().connect_terminal({
        query: { target, terminal },
        ...callbacks,
      });
    },
    [target, terminal],
  );
  if (!page.canExecute) return <Text>Terminal connections require Operator access.</Text>;
  return (
    <Terminal makeWs={makeWs} selected={selected} _reconnect={_reconnect} />
  );
}
