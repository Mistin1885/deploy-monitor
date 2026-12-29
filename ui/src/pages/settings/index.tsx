import { useNavigationAccess } from "@/components/permissions/navigation-access";
import { lazy } from "react";
import { useSettingsView, useUser } from "@/lib/hooks";
import { Stack, Text } from "@mantine/core";
import SettingsCoreInfo from "./core-info";
import { MobileFriendlyTabs } from "mogh_ui";
import ExportToml from "@/components/export-toml";
import SettingsVariables from "./variables";
import SettingsTags from "./tags";
import SettingsProviders from "./providers";
import { ICONS } from "@/lib/icons";
import SettingsOnboardingKeys from "./onboarding";
import SettingsAssistant from "./assistant";
import { Bot } from "lucide-react";
import GroupProviders from "./providers/group";
import SettingsUsers from "./users";

const Resources = lazy(() => import("@/pages/resources"));

export default function Settings() {
  const user = useUser().data;
  const navigation = useNavigationAccess();
  const [view, setView] = useSettingsView();
  if (!navigation.ready) return null;
  if (!navigation.visible("/settings")) return <Text>Settings are not available for your groups.</Text>;
  const currentView = user?.admin
    ? view === "Builders" ? "Variables" : view
    : view === "Tags" || (view === "Alerters" && navigation.alerters) ? view : "Providers";
  return (
    <Stack gap="xl" mb="50vh">
      {user?.admin && <SettingsCoreInfo />}
      <MobileFriendlyTabs
        value={currentView}
        onValueChange={setView as any}
        actions={currentView === "Variables" && <ExportToml includeVariables />}
        tabsProps={{ color: "green" }}
        tabs={[
          { value: "AI Assistant", content: <SettingsAssistant />, icon: Bot, hidden: !user?.admin },
          {
            value: "Variables",
            hidden: !user?.admin,
            content: <SettingsVariables />,
            icon: ICONS.Variable,
          },
          {
            value: "Tags",
            content: <SettingsTags />,
            icon: ICONS.Tag,
          },
          {
            value: "Alerters",
            hidden: !user?.admin && !navigation.alerters,
            content: <Resources _type="Alerter" />,
            icon: ICONS.Alerter,
          },
          {
            value: "Providers",
            content: user?.admin ? <SettingsProviders /> : <GroupProviders />,
            icon: ICONS.Provider,
          },
          {
            value: "Users",
            content: <SettingsUsers />,
            icon: ICONS.User,
            hidden: !user?.admin,
          },
          {
            value: "Onboarding",
            hidden: !user?.admin,
            content: <SettingsOnboardingKeys />,
            icon: ICONS.OnboardingKey,
          },
        ]}
      />
    </Stack>
  );
}
