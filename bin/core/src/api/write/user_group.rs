use std::{collections::HashMap, str::FromStr};

use anyhow::{Context, anyhow};
use database::mungos::{
  by_id::{delete_one_by_id, find_one_by_id, update_one_by_id},
  find::find_collect,
  mongodb::bson::{doc, oid::ObjectId},
};
use komodo_client::{
  api::write::*,
  entities::{komodo_timestamp, user_group::UserGroup},
};
use mogh_error::AddStatusCodeError;
use mogh_resolver::Resolve;
use reqwest::StatusCode;

use crate::state::db_client;

use super::WriteArgs;

impl Resolve<WriteArgs> for CreateUserGroup {
  #[instrument(
    "CreateUserGroup",
    skip_all,
    fields(
      operator = admin.id,
      group = self.name,
    )
  )]
  async fn resolve(
    self,
    WriteArgs { user: admin }: &WriteArgs,
  ) -> mogh_error::Result<UserGroup> {
    if !admin.admin {
      return Err(
        anyhow!("This call is admin only")
          .status_code(StatusCode::FORBIDDEN),
      );
    }
    let mut user_group = UserGroup {
      name: self.name,
      owned: crate::access::owner_permissions(),
      id: Default::default(),
      everyone: Default::default(),
      users: Default::default(),
      all: Default::default(),
      updated_at: komodo_timestamp(),
      ..Default::default()
    };
    if crate::access::active() { crate::access::enable_member_features(&mut user_group); }
    let _access_guard = crate::access::MUTATION.lock().await;
    let db = db_client();
    let id = db
      .user_groups
      .insert_one(user_group)
      .await
      .context("failed to create UserGroup on db")?
      .inserted_id
      .as_object_id()
      .context("inserted id is not ObjectId")?
      .to_string();
    let res = find_one_by_id(&db.user_groups, &id)
      .await
      .context("failed to query db for user groups")?
      .context("user group at id not found")?;
    Ok(res)
  }
}

impl Resolve<WriteArgs> for RenameUserGroup {
  #[instrument(
    "RenameUserGroup",
    skip_all,
    fields(
      operator = admin.id,
      group = self.id,
      new_name = self.name,
    )
  )]
  async fn resolve(
    self,
    WriteArgs { user: admin }: &WriteArgs,
  ) -> mogh_error::Result<UserGroup> {
    if !admin.admin {
      return Err(
        anyhow!("This call is admin only")
          .status_code(StatusCode::FORBIDDEN),
      );
    }
    let _access_guard = crate::access::MUTATION.lock().await;
    crate::access::protect_group(&self.id, None).await?;
    let db = db_client();
    update_one_by_id(
      &db.user_groups,
      &self.id,
      doc! { "$set": { "name": self.name } },
      None,
    )
    .await
    .context("failed to rename UserGroup on db")?;
    let res = find_one_by_id(&db.user_groups, &self.id)
      .await
      .context("failed to query db for UserGroups")?
      .context("no user group with given id")?;
    Ok(res)
  }
}

impl Resolve<WriteArgs> for DeleteUserGroup {
  #[instrument(
    "DeleteUserGroup",
    skip_all,
    fields(
      operator = admin.id,
      group = self.id,
    )
  )]
  async fn resolve(
    self,
    WriteArgs { user: admin }: &WriteArgs,
  ) -> mogh_error::Result<UserGroup> {
    if !admin.admin {
      return Err(
        anyhow!("This call is admin only")
          .status_code(StatusCode::FORBIDDEN),
      );
    }

    let _access_guard = crate::access::MUTATION.lock().await;
    crate::access::protect_group(&self.id, None).await?;
    if crate::access::active() && crate::access::owned_count(&self.id).await? > 0 { return Err(anyhow!("Transfer owned resources before deleting this group").into()); }
    if crate::access::active() && crate::access::group(&self.id).await?.system == crate::access::FALLBACK {
      return Err(anyhow!("The default group is reserved for users without explicit membership").into());
    }
    let db = db_client();

    let ug = find_one_by_id(&db.user_groups, &self.id)
      .await
      .context("failed to query db for UserGroups")?
      .context("no UserGroup found with given id")?;

    delete_one_by_id(&db.user_groups, &self.id, None)
      .await
      .context("failed to delete UserGroup from db")?;

    db.permissions
      .delete_many(doc! {
        "user_target.type": "UserGroup",
        "user_target.id": self.id,
      })
      .await
      .context("failed to clean up UserGroups permissions. User Group has been deleted")?;

    Ok(ug)
  }
}

impl Resolve<WriteArgs> for AddUserToUserGroup {
  #[instrument(
    "AddUserToUserGroup",
    skip_all,
    fields(
      operator = admin.id,
      group = self.user_group,
      user = self.user,
    )
  )]
  async fn resolve(
    self,
    WriteArgs { user: admin }: &WriteArgs,
  ) -> mogh_error::Result<UserGroup> {
    if !admin.admin {
      return Err(
        anyhow!("This call is admin only")
          .status_code(StatusCode::FORBIDDEN),
      );
    }

    let _access_guard = crate::access::MUTATION.lock().await;
    if crate::access::active() && crate::access::group(&self.user_group).await?.system == crate::access::FALLBACK {
      return Err(anyhow!("The default group is reserved for users without explicit membership").into());
    }
    let db = db_client();

    let filter = match ObjectId::from_str(&self.user) {
      Ok(id) => doc! { "_id": id },
      Err(_) => doc! { "username": &self.user },
    };
    let user = db
      .users
      .find_one(filter)
      .await
      .context("failed to query mongo for users")?
      .context("no matching user found")?;

    let filter = match ObjectId::from_str(&self.user_group) {
      Ok(id) => doc! { "_id": id },
      Err(_) => doc! { "name": &self.user_group },
    };
    db.user_groups
      .update_one(
        filter.clone(),
        doc! { "$addToSet": { "users": &user.id } },
      )
      .await
      .context("failed to add user to group on db")?;
    let res = db
      .user_groups
      .find_one(filter)
      .await
      .context("failed to query db for UserGroups")?
      .context("no user group with given id")?;
    Ok(res)
  }
}

impl Resolve<WriteArgs> for RemoveUserFromUserGroup {
  #[instrument(
    "RemoveUserFromUserGroup",
    skip_all,
    fields(
      operator = admin.id,
      group = self.user_group,
      user = self.user,
    )
  )]
  async fn resolve(
    self,
    WriteArgs { user: admin }: &WriteArgs,
  ) -> mogh_error::Result<UserGroup> {
    if !admin.admin {
      return Err(
        anyhow!("This call is admin only")
          .status_code(StatusCode::FORBIDDEN),
      );
    }

    let _access_guard = crate::access::MUTATION.lock().await;
    let db = db_client();

    let filter = match ObjectId::from_str(&self.user) {
      Ok(id) => doc! { "_id": id },
      Err(_) => doc! { "username": &self.user },
    };
    let user = db
      .users
      .find_one(filter)
      .await
      .context("failed to query mongo for users")?
      .context("no matching user found")?;

    let filter = match ObjectId::from_str(&self.user_group) {
      Ok(id) => doc! { "_id": id },
      Err(_) => doc! { "name": &self.user_group },
    };
    let current = crate::access::group(&self.user_group).await?;
    let remaining:Vec<_> = current.users.iter().filter(|id|*id!=&user.id).cloned().collect();
    crate::access::protect_group(&current.id, Some(&remaining)).await?;
    db.user_groups
      .update_one(
        filter.clone(),
        doc! { "$pull": { "users": &user.id } },
      )
      .await
      .context("failed to add user to group on db")?;
    let res = db
      .user_groups
      .find_one(filter)
      .await
      .context("failed to query db for UserGroups")?
      .context("no user group with given id")?;
    Ok(res)
  }
}

impl Resolve<WriteArgs> for SetUsersInUserGroup {
  #[instrument(
    "SetUsersInUserGroup",
    skip_all,
    fields(
      operator = admin.id,
      group = self.user_group,
      users = format!("{:?}", self.users)
    )
  )]
  async fn resolve(
    self,
    WriteArgs { user: admin }: &WriteArgs,
  ) -> mogh_error::Result<UserGroup> {
    if !admin.admin {
      return Err(
        anyhow!("This call is admin only")
          .status_code(StatusCode::FORBIDDEN),
      );
    }

    let _access_guard = crate::access::MUTATION.lock().await;
    if crate::access::active() && crate::access::group(&self.user_group).await?.system == crate::access::FALLBACK {
      return Err(anyhow!("The default group is reserved for users without explicit membership").into());
    }
    let db = db_client();

    let all_users = find_collect(&db.users, None, None)
      .await
      .context("failed to query db for users")?
      .into_iter()
      .map(|u| (u.username, u.id))
      .collect::<HashMap<_, _>>();

    // Make sure all users are user ids
    let users = self
      .users
      .into_iter()
      .filter_map(|user| match ObjectId::from_str(&user) {
        Ok(_) => Some(user),
        Err(_) => all_users.get(&user).cloned(),
      })
      .collect::<Vec<_>>();

    let filter = match ObjectId::from_str(&self.user_group) {
      Ok(id) => doc! { "_id": id },
      Err(_) => doc! { "name": &self.user_group },
    };
    crate::access::protect_group(&self.user_group, Some(&users)).await?;
    db.user_groups
      .update_one(filter.clone(), doc! { "$set": { "users": users } })
      .await
      .context("failed to set users on user group")?;
    let res = db
      .user_groups
      .find_one(filter)
      .await
      .context("failed to query db for UserGroups")?
      .context("no user group with given id")?;
    Ok(res)
  }
}

impl Resolve<WriteArgs> for SetEveryoneUserGroup {
  #[instrument(
    "SetEveryoneUserGroup",
    skip_all,
    fields(
      operator = admin.id,
      group = self.user_group,
      everyone = self.everyone,
    )
  )]
  async fn resolve(
    self,
    WriteArgs { user: admin }: &WriteArgs,
  ) -> mogh_error::Result<UserGroup> {
    if !admin.admin {
      return Err(
        anyhow!("This call is admin only")
          .status_code(StatusCode::FORBIDDEN),
      );
    }

    let _access_guard = crate::access::MUTATION.lock().await;
    crate::access::protect_group(&self.user_group, None).await?;
    if crate::access::active() && crate::access::group(&self.user_group).await?.system == crate::access::FALLBACK {
      return Err(anyhow!("The default group is reserved for users without explicit membership").into());
    }
    let db = db_client();

    let filter = match ObjectId::from_str(&self.user_group) {
      Ok(id) => doc! { "_id": id },
      Err(_) => doc! { "name": &self.user_group },
    };
    db.user_groups
      .update_one(
        filter.clone(),
        doc! { "$set": { "everyone": self.everyone } },
      )
      .await
      .context("failed to set everyone on user group")?;
    let res = db
      .user_groups
      .find_one(filter)
      .await
      .context("failed to query db for UserGroups")?
      .context("no user group with given id")?;
    Ok(res)
  }
}
