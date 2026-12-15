import { Alert, Button, Group, Text } from "@mantine/core";
import { TriangleAlert } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { access } from "@/components/permissions/access-api";
import { useFullStack } from ".";
import { assess, detect, type Check } from "./persistence";
import { useMemo } from "react";
export function useStorageCheck(id: string) {
  const stack = useFullStack(id);
  const server = stack?.config?.server_id;
  const source = useMemo(
    () =>
      detect(
        [
          stack?.config?.file_contents ?? "",
          ...(stack?.info?.remote_contents ?? [])
            .filter((f) => /\.ya?ml$/i.test(f.path))
            .map((f) => f.contents),
        ].filter(Boolean),
      ),
    [stack],
  );
  const check = useQuery({
    queryKey: ["storage", "check", server, id],
    queryFn: () => access<Check>("storage", { op: "check", server, stack: id }),
    enabled: !!server,
    retry: false,
    refetchInterval: 30000,
  });
  return { source, server, check, stack };
}
export function StorageWarning({
  id,
  review,
}: {
  id: string;
  review?: () => void;
}) {
  const { source, server, check } = useStorageCheck(id);
  if (!server || check.isLoading) return null;
  const message = assess(check.isError ? undefined : check.data, source);
  if (!message) return null;
  return (
    <Alert
      mb="md"
      color={check.data?.missing ? "red" : "orange"}
      icon={<TriangleAlert size={20} />}
      title="Persistence needs review"
      role="alert"
    >
      <Group justify="space-between">
        <Text size="sm" flex={1} miw={200}>
          {message}
        </Text>
        {review && (
          <Button color="orange" variant="light" size="xs" onClick={review}>
            Review volumes
          </Button>
        )}
      </Group>
    </Alert>
  );
}
