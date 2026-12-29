import { useEffect, useState } from "react";
import { Button, Center, Stack, Text } from "@mantine/core";
import { MoghAuth } from "komodo_client";
import { LoadingScreen } from "mogh_ui";
import { KOMODO_BASE_URL } from "@/main";

export default function Guide() {
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    document.title = "Deploy Monitor · 操作手冊";
    const controller = new AbortController();
    let objectUrl: string | undefined;
    async function load() {
      const response = await fetch(`${KOMODO_BASE_URL}/user/guide`, {
        headers: { authorization: MoghAuth.LOGIN_TOKENS.jwt() || "" },
        credentials: "include",
        signal: controller.signal,
      });
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/html")) {
        throw new Error("Guide unavailable");
      }
      const html = await response.blob();
      if (controller.signal.aborted) return;
      // A separate document keeps the manual's styles and anchor links isolated.
      objectUrl = URL.createObjectURL(html);
      setUrl(objectUrl);
    }
    load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, []);

  if (failed) {
    return (
      <Center h="100dvh">
        <Stack align="center">
          <Text>操作手冊載入失敗，請確認登入狀態後重試。</Text>
          <Button onClick={() => window.location.reload()}>重新載入</Button>
        </Stack>
      </Center>
    );
  }
  if (!url) return <LoadingScreen />;
  return (
    <iframe
      title="Deploy Monitor 操作手冊"
      sandbox="allow-scripts"
      src={url}
      style={{ position: "fixed", inset: 0, width: "100%", height: "100%", border: 0 }}
    />
  );
}
