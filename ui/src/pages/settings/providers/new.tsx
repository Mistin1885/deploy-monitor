import GitTokenHelp from "./token-help";
import { useInvalidate, useWrite } from "@/lib/hooks";
import { ICONS } from "@/lib/icons";
import {
  Button,
  Group,
  Modal,
  Stack,
  Switch,
  Text,
  TextInput,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { notifications } from "@mantine/notifications";
import { CircleCheckBig } from "lucide-react";
import { ChangeEvent, useState } from "react";

export default function NewProviderAccount({
  type,
  defaultDomain = "",
}: {
  type: "GitProvider" | "ImageRegistry";
  defaultDomain?: string;
}) {
  const [opened, { open, close }] = useDisclosure();
  const [domain, setDomain] = useState(defaultDomain);
  const [https, setHttps] = useState(true);
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const invalidate = useInvalidate();
  const { mutate: create, isPending } = useWrite(`Create${type}Account`, {
    onSuccess: () => {
      invalidate([`List${type}Accounts`]);
      notifications.show({ message: "Account created" });
      close();
    },
  });
  const submit = () => create({ account: { domain, https, username, token } });

  const form: Array<
    | undefined
    | [string, string, (e: ChangeEvent<HTMLInputElement>) => void, false]
    | [string, boolean, (checked: boolean) => void, true]
  > = [
    [
      "Domain",
      domain,
      (e: ChangeEvent<HTMLInputElement>) => setDomain(e.target.value),
      false,
    ],
    type === "GitProvider"
      ? ["Use HTTPS", https, (https: boolean) => setHttps(https), true]
      : undefined,
    [
      "Username",
      username,
      (e: ChangeEvent<HTMLInputElement>) => setUsername(e.target.value),
      false,
    ],
    [
      "Token",
      token,
      (e: ChangeEvent<HTMLInputElement>) => setToken(e.target.value),
      false,
    ],
  ];
  const accountType =
    type === "ImageRegistry" ? "Registry Account" : "Git Account";

  return (
    <>
      <Modal
        opened={opened}
        onClose={close}
        title={<Text size="lg">Create {accountType}</Text>}
        size="lg"
      >
        <Stack>
          {form.map((item) => {
            if (!item) return;

            const [title, value, onChange, bool] = item;

            if (bool) {
              return (
                <Group key={title} justify="space-between">
                  {title}
                  <Switch
                    checked={value}
                    onChange={(e) => onChange(e.target.checked)}
                  />
                </Group>
              );
            }

            return (
              <Group key={title} justify="space-between" align="center" wrap="wrap" gap="xs">
                <Group gap={4} align="center" wrap="nowrap" w={100}>
                  <Text component="label" htmlFor={`new-${type}-${title}`} size="sm" lh={1}>{title}</Text>
                  {title === "Token" && type === "GitProvider" && <GitTokenHelp />}
                </Group>
                <TextInput
                  id={`new-${type}-${title}`}
                  aria-label={title}
                  type={title === "Token" ? "password" : "text"}
                  placeholder={`Input ${title.toLowerCase()}`}
                  value={value}
                  onChange={onChange}
                  style={{ flex: "1 1 200px", minWidth: 0 }}
                />
              </Group>
            );
          })}

          <Group justify="end">
            <Button
              leftSection={<CircleCheckBig size="1rem" />}
              onClick={submit}
              loading={isPending}
            >
              Create
            </Button>
          </Group>
        </Stack>
      </Modal>

      <Button leftSection={<ICONS.Create size="1rem" />} onClick={open}>
        New Account
      </Button>
    </>
  );
}
