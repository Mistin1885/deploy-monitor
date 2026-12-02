import { usableResourcePath } from "@/lib/utils";
import { RESOURCE_TARGETS, ResourceComponents, UsableResource } from ".";
import { Group, GroupProps, Text, TextProps } from "@mantine/core";
import { Link } from "react-router-dom";
import { TemplateMarker } from "@/components/template-marker";

export interface ResourceLinkProps extends TextProps {
  type: UsableResource;
  id: string;
  onClick?: () => void;
  noColor?: boolean;
  groupProps?: GroupProps;
  iconSize?: string | number;
  /** The id field expects the resource name */
  useName?: boolean;
}

export default function ResourceLink({
  type,
  id,
  onClick,
  noColor,
  groupProps,
  iconSize,
  useName,
  ...textProps
}: ResourceLinkProps) {
  const RC = ResourceComponents[type];
  const resource = RC.useListItem(id, useName);
  // Historical records remain readable without reopening retired resource pages.
  if (!RESOURCE_TARGETS.includes(type) && type !== "Deployment") {
    return (
      <Text c="dimmed" title="Archived resource" {...textProps}>
        {resource?.name ?? id} (archived)
      </Text>
    );
  }
  return (
    <Group
      title={`${type === "Stack" ? "Deployment" : type} - ${resource?.name}`}
      renderRoot={(props) => (
        <Link to={`/${usableResourcePath(type)}/${id}`} {...props} />
      )}
      onClick={(e) => {
        e.stopPropagation();
        onClick?.();
      }}
      wrap="nowrap"
      gap="xs"
      {...groupProps}
    >
      <RC.Icon
        id={useName ? resource?.id : id}
        noColor={noColor}
        size={iconSize}
      />
      <Text
        className="hover-underline"
        style={{ textWrap: "nowrap" }}
        fz={{ base: "sm", lg: "md" }}
        {...textProps}
      >
        {resource?.name ?? "Unknown"}
      </Text>
      {resource?.template && <TemplateMarker type={type} />}
    </Group>
  );
}
