import { Badge } from "@mantine/core";

export const volumeColors: Record<string, string> = {
  Available: "blue",
  Attached: "yellow",
  Conflict: "red",
  Missing: "red",
  Pending: "orange",
  "In Use": "green",
  Unknown: "gray",
};

const colors: Record<string, string> = {
  ...volumeColors,
  History: "yellow",
  Succeeded: "green",
  Running: "blue",
  Failed: "red",
  "NO RESOURCE": "orange",
  Included: "green",
  Partial: "yellow",
  Excluded: "gray",
  Dangling: "orange",
};

export function ResourceStatus({ status }: { status: string }) {
  return (
    <Badge miw={100} color={colors[status] ?? colors.Unknown}>
      {status}
    </Badge>
  );
}
