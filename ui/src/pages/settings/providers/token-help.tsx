import { ActionIcon, Anchor, Code, Group, List, Modal, Stack, Table, Text, Tooltip } from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { CircleHelp, ExternalLink } from "lucide-react";

export default function GitTokenHelp() {
  const [opened, { open, close }] = useDisclosure();
  return <>
    <Tooltip label="GitHub token setup" withArrow>
      <ActionIcon variant="subtle" color="gray" size="sm" aria-label="GitHub token setup" onClick={open} style={{ flexShrink: 0 }}><CircleHelp size={16} /></ActionIcon>
    </Tooltip>
    <Modal opened={opened} onClose={close} title="GitHub token setup" size="lg">
      <Stack gap="lg" style={{ "--mantine-color-dimmed": "light-dark(var(--mantine-color-gray-7), var(--mantine-color-gray-5))" }}>
        <Text size="sm" c="dimmed">Create a fine-grained personal access token for the repositories you want to deploy.</Text>
        <List type="ordered" spacing="md" size="sm">
          <List.Item><Text size="sm" fw={500}>Open token settings</Text><Text size="sm" c="dimmed">GitHub profile menu → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.</Text></List.Item>
          <List.Item><Text size="sm" fw={500}>Choose the owner and repositories</Text><Text size="sm" c="dimmed">Enter a name and expiration date. Choose the repository's user or organization as Resource owner. Under Repository access, choose Only select repositories.</Text></List.Item>
          <List.Item><Text size="sm" fw={500}>Set repository permissions</Text><Text size="sm" c="dimmed">Under Permissions, select Repositories → Add permissions → Contents. Metadata is required and included automatically. You do not need to select Codespaces or Codespaces metadata.</Text></List.Item>
        </List>
        <Table.ScrollContainer minWidth={440}><Table verticalSpacing="sm" withTableBorder><Table.Thead><Table.Tr><Table.Th>Permission item</Table.Th><Table.Th>Read & deploy</Table.Th><Table.Th>Also push files</Table.Th></Table.Tr></Table.Thead><Table.Tbody>
          <Table.Tr><Table.Td>Contents</Table.Td><Table.Td>Read-only</Table.Td><Table.Td>Read and write</Table.Td></Table.Tr>
          <Table.Tr><Table.Td>Metadata (Required)</Table.Td><Table.Td>Read-only</Table.Td><Table.Td>Read-only</Table.Td></Table.Tr>
        </Table.Tbody></Table></Table.ScrollContainer>
        <Text size="sm">Only two repository permission items are needed, including the required Metadata item. Keep Account and Organization permissions unselected for this workflow.</Text>
        <Text size="sm" c="dimmed">Leave other items unselected, including Codespaces, Codespaces metadata, Codespaces lifecycle admin, Codespaces secrets, Commit statuses, Deployments, Actions, Administration, Webhooks and Workflows. Deploy Monitor builds with Docker; it does not call GitHub Codespaces or GitHub Deployments.</Text>
        <Stack gap="xs"><Text size="sm" fw={500}>Read-only is a supported setup</Text><Text size="sm" c="dimmed">Missing Compose or Dockerfile files do not mean your token needs write access. In Deployment → Info, edit a local example and use its copy icon. Add the file to the repository yourself, or ask a maintainer to commit it, then select Refresh files. Keep Save files from here off unless you want this service to push commits.</Text></Stack>
        <Stack gap="xs"><Text size="sm" fw={500}>Copy the token to Deploy Monitor</Text><Text size="sm" c="dimmed">Select Generate token and copy the value. Use <Code px={6} py={2}>github.com</Code> as Domain, enable HTTPS, enter your GitHub username, and paste the token into the Token field.</Text></Stack>
        <Text size="sm" c="dimmed">Organization approval may be required for private repositories. Tokens respect your account access and branch protection. Use a writable branch if direct pushes are restricted. Contents write access is optional and applies only to saving ordinary repository files. Editing GitHub Actions workflow files is outside this setup.</Text>
        <Group justify="space-between" gap="sm"><Anchor href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener noreferrer" size="sm" style={{ color: "light-dark(var(--mantine-color-blue-8), var(--mantine-color-blue-4))" }}>Create token <ExternalLink size={12} /></Anchor><Anchor href="https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens" target="_blank" rel="noopener noreferrer" size="sm" style={{ color: "light-dark(var(--mantine-color-blue-8), var(--mantine-color-blue-4))" }}>GitHub documentation</Anchor><Anchor href="https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens" target="_blank" rel="noopener noreferrer" size="sm" style={{ color: "light-dark(var(--mantine-color-blue-8), var(--mantine-color-blue-4))" }}>Full permission reference</Anchor></Group>
      </Stack>
    </Modal>
  </>;
}
