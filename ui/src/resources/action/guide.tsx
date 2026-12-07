import { Accordion, Anchor, Code, Group, Stack, Text } from "@mantine/core";
import SourceCopyButton from "@/resources/stack/source-copy-button";

const examples = [
  {
    title: "1. First run — read-only check",
    description: "Copy into Action File, save, then select Run Action and confirm. Open Last run or Updates for output. This example makes no changes.",
    code: `const version = await komodo.read("GetVersion", {});
console.log("Deploy Monitor version:", version.version);
console.log("Message:", ARGS.message ?? "Hello from Actions");`,
  },
  {
    title: "2. Arguments and validation",
    description: 'In Arguments, choose JSON and set {"message":"Hello","count":3}. In a Procedure, choose Run Action, select this Action, then use its Arguments field to override defaults. Argument values are literal data, not code or secret references.',
    code: `const message = ARGS.message;
const count = Number(ARGS.count ?? 1);
if (typeof message !== "string" || !message.trim()) {
  throw new Error("Provide a non-empty message argument");
}
if (!Number.isInteger(count) || count < 1 || count > 10) {
  throw new Error("count must be an integer from 1 to 10");
}
for (let i = 0; i < count; i++) console.log(message);`,
  },
  {
    title: "3. Deploy an approved service",
    description: "This changes a running service. Replace the fixed name with a Deployment you intend to operate. Keep targets and API methods controlled by the administrator; do not accept arbitrary operations from ARGS.",
    code: `const result = await komodo.execute_and_poll("DeployStack", {
  stack: "my-approved-deployment",
});
if (Array.isArray(result) || !result.success) {
  throw new Error("Deployment failed; inspect its update log");
}
console.log("Deployment completed");`,
  },
];

export default function ActionGuide() {
  return <Stack gap="xs" style={{ minWidth: 0 }}>
    <Text size="sm">Actions run TypeScript / JavaScript in Deno inside the Core container. Write the function body directly: use <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>await</Code>, <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>const</Code>, loops, and <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>throw new Error(...)</Code>. Python and Bash cannot be pasted here; use a Script Deployment for those.</Text>
    <Accordion variant="contained" styles={{ content: { minWidth: 0 }, label: { whiteSpace: "normal" } }}>
      <Accordion.Item value="guide">
        <Accordion.Control>Action guide &amp; copyable examples</Accordion.Control>
        <Accordion.Panel>
          <Stack gap="lg" style={{ minWidth: 0 }}>
            <Text size="sm"><Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>komodo</Code> is the authenticated API client; <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>ARGS</Code> contains merged arguments. <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>Types</Code>, <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>JSON</Code>, <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>YAML</Code>, <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>TOML</Code>, <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>fetch</Code> and Deno APIs are available. No client setup or API key is needed. Use dynamic <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>await import(...)</Code> for modules; static import/export statements do not belong inside this function body. External modules require network access.</Text>
            {examples.map(example => <Stack key={example.title} gap="xs" style={{ minWidth: 0 }}>
              <Group justify="space-between"><Text fw={600}>{example.title}</Text><SourceCopyButton content={example.code} label={example.title} text="Copy example" /></Group>
              <Text size="sm">{example.description}</Text>
              <Code block style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{example.code}</Code>
            </Stack>)}
            <Text size="sm">Wait for API calls with <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>await</Code>. <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>komodo.execute</Code> returns when the task starts; use <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>komodo.execute_and_poll</Code> to wait for completion and check <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>success</Code>. An uncaught error marks the Action failed. <Code p={0} px="0.25em" style={{ lineHeight: "inherit", whiteSpace: "normal", overflowWrap: "anywhere", boxDecorationBreak: "clone" }}>console.error</Code> only prints a message; throw an error to fail the run. Find stdout and stderr under Last run, or open Updates for setup errors and full history.</Text>
            <Text size="sm">Procedure stages run in order; executions in one stage run in parallel. Run Action targets one Action with optional argument overrides. Batch Run Action matches names or tags within your Execute permissions and uses each Action’s default arguments. Send Alert needs an enabled, authorized alerter that accepts Custom alerts.</Text>
            <Text size="sm">Administrator note: Actions are trusted automation with Deno permissions and the platform Action service account. Grant Execute only for code you have reviewed, validate ARGS, and keep commands and target resources fixed or explicitly allowlisted. Secrets Search inserts references into administrator-authored code; never print secrets.</Text>
            <Anchor href="/docs" target="_blank" size="sm">Open local API reference for request fields and example bodies</Anchor>
          </Stack>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  </Stack>;
}
