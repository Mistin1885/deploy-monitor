import { ActionIcon, Button, Group, Modal, Stack, Text, Textarea, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { Check, Copy } from "lucide-react";
import { useState } from "react";

// LAN HTTP does not expose navigator.clipboard. Keep a user-gesture fallback
// and an explicit manual-copy option instead of claiming that copying succeeded.
export default function SourceCopyButton({ content, label, text }: { content: string; label: string; text?: string }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const copy = async () => {
    let success = false;
    try {
      if (window.isSecureContext && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(content);
        success = true;
      }
    } catch { /* Try the HTTP-compatible path below. */ }
    if (!success) {
      const previous = document.activeElement as HTMLElement | null;
      const field = document.createElement("textarea");
      field.value = content;
      field.style.cssText = "position:fixed;left:0;top:0;opacity:0;pointer-events:none";
      document.body.appendChild(field);
      field.focus(); field.select();
      try { success = document.execCommand("copy"); } catch { success = false; }
      finally { field.remove(); previous?.focus({ preventScroll: true }); }
    }
    if (success) {
      setCopied(content);
      notifications.show({ message: `Copied ${label}.`, color: "green" });
    } else setManual(true);
  };
  return <>
    {text ? <Button variant="default" leftSection={copied === content ? <Check size={16} /> : <Copy size={16} />} onClick={copy}>{copied === content ? 'Copied' : text}</Button> : <Tooltip label={`Copy ${label}`} withArrow><ActionIcon size="lg" variant="default" aria-label={`Copy ${label}`} onClick={copy}>{copied === content ? <Check size={18} /> : <Copy size={18} />}</ActionIcon></Tooltip>}
    <Modal opened={manual} onClose={() => setManual(false)} title="Copy file contents">
      <Stack><Text size="sm">This browser could not copy automatically. Select the text below and press Ctrl+C (or Cmd+C).</Text><Textarea aria-label="File contents to copy" value={content} readOnly autosize minRows={8} maxRows={16} onFocus={e => e.currentTarget.select()} /><Group justify="end"><Button variant="default" onClick={() => setManual(false)}>Close</Button></Group></Stack>
    </Modal>
  </>;
}
