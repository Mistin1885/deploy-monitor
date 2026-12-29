import { Alert } from "@mantine/core";
import { useUser } from "@/lib/hooks";

export function StorageAdvice() {
  const admin = useUser().data?.admin;
  if (!admin) return null;
  return (
    <Alert title="Recommended: create a managed volume first">
      For persistent data, create and attach a directory in Volumes instead of
      setting a host path in Compose. This keeps data together for backups.
      As an administrator, you can confirm to keep your Compose settings.
    </Alert>
  );
}
