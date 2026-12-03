use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use typeshare::typeshare;

use crate::deserializers::string_list_deserializer;

use super::{
  I64, MongoId, ResourceTargetVariant,
  permission::{PermissionLevel, PermissionLevelAndSpecifics},
};

/// Permission users at the group level.
///
/// All users that are part of a group inherit the group's permissions.
/// A user can be a part of multiple groups. A user's permission on a particular resource
/// will be resolved to be the maximum permission level between the user's own permissions and
/// any groups they are a part of.
#[typeshare]
#[derive(Serialize, Deserialize, Debug, Clone, Default)]
#[cfg_attr(feature = "utoipa", derive(utoipa::ToSchema))]
#[cfg_attr(
  feature = "mongo",
  derive(mongo_indexed::derive::MongoIndexed)
)]
pub struct UserGroup {
  /// The Mongo ID of the UserGroup.
  /// This field is de/serialized from/to JSON as
  /// `{ "_id": { "$oid": "..." }, ...(rest of serialized User) }`
  #[serde(
    default,
    rename = "_id",
    skip_serializing_if = "String::is_empty",
    with = "bson::serde_helpers::hex_string_as_object_id"
  )]
  pub id: MongoId,

  /// A name for the user group
  #[cfg_attr(feature = "mongo", unique_index)]
  pub name: String,

  /// Whether all users will implicitly have the permissions in this group.
  #[cfg_attr(feature = "mongo", index)]
  #[serde(default)]
  pub everyone: bool,

  /// User ids of group members
  #[cfg_attr(feature = "mongo", index)]
  #[serde(default, deserialize_with = "string_list_deserializer")]
  pub users: Vec<String>,

  /// Give the user group elevated permissions on all resources of a certain type
  #[serde(default)]
  #[cfg_attr(feature = "utoipa", schema(value_type = HashMap<ResourceTargetVariant, PermissionLevelAndSpecifics>))]
  pub all:
    IndexMap<ResourceTargetVariant, PermissionLevelAndSpecifics>,

  /// Platform administration is granted by group membership, never user flags.
  #[serde(default)]
  pub platform_admin: bool,
  /// Resource types members may create for this group.
  #[serde(default)]
  pub create: Vec<ResourceTargetVariant>,
  /// Permissions members receive on resources owned by this group.
  #[serde(default)]
  pub owned: PermissionLevelAndSpecifics,
  /// Git account usernames usable by members (tokens remain server-side).
  #[serde(default)]
  pub git_accounts: Vec<String>,
  #[serde(default)]
  pub git_write_accounts: Vec<String>,
  /// Additional feature gates, intersected with resource permissions.
  #[serde(default)]
  #[cfg_attr(feature = "utoipa", schema(value_type = HashMap<String, PermissionLevel>))]
  pub pages: IndexMap<String, PermissionLevel>,
  /// Protected built-in group identifier, independent of display name.
  #[serde(default)]
  pub system: String,

  /// Unix time (ms) when user group last updated
  #[serde(default)]
  pub updated_at: I64,
}
