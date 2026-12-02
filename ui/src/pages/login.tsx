import { LoginPage } from "mogh_ui";
import { useUserInvalidate } from "@/lib/hooks";

export default function Login(props: {
  passkeyIsPending?: boolean;
  totpIsPending?: boolean;
}) {
  const userInvalidate = useUserInvalidate();
  return (
    <LoginPage
      {...props}
      appName="BU18-RD2"
      iconLink="/server.svg"
      iconLinkAlt="Server"
      exampleConfigLink="/docs"
      onLogin={userInvalidate}
    />
  );
}
