import { Fragment } from 'react';
import { Anchor, Code, Text } from '@mantine/core';

// Render a small Markdown subset as React nodes. No HTML, images or executable URLs.
function inline(text: string) {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g).map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`') && part.endsWith('`')) return <Code key={i} p={0} px="0.25em" style={{ lineHeight: 'inherit', whiteSpace: 'break-spaces', overflowWrap: 'anywhere', boxDecorationBreak: 'clone' }}>{part.slice(1, -1)}</Code>;
    const link = part.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
    if (link) return <Anchor key={i} href={link[2]} target="_blank" rel="noopener noreferrer">{link[1]}</Anchor>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}
export default function AssistantMessage({ text }: { text: string }) {
  return <>{text.split(/(```[^\n]*\n[\s\S]*?```)/g).map((part, i) => part.startsWith('```')
    ? <Code key={i} block my="xs" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{part.replace(/^```[^\n]*\n/, '').replace(/```$/, '')}</Code>
    : <Text key={i} size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{inline(part)}</Text>)}</>;
}
