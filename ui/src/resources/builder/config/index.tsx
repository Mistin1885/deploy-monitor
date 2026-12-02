import UrlBuilderConfig from "./url";
import ServerBuilderConfig from "./server";
import { Alert } from "@mantine/core";
import { useFullBuilder } from "..";

export default function BuilderConfig({ id }: { id: string }) {
  const config = useFullBuilder(id)?.config;
  switch (config?.type) {
    case "Aws":
      return <Alert color="orange" title="AWS EC2 is no longer supported">This record preserves legacy settings. Use a connected Server or URL builder.</Alert>;
    case "Server":
      return <ServerBuilderConfig id={id} />;
    case "Url":
      return <UrlBuilderConfig id={id} />;
  }
}
