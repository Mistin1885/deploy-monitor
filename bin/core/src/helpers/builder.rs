use std::{collections::HashMap, time::Duration};

use anyhow::{Context, anyhow};
use database::mungos::mongodb::bson::oid::ObjectId;
use futures_util::{StreamExt, stream::FuturesOrdered};
use komodo_client::entities::{
  Version,
  builder::{Builder, BuilderConfig},
  server::{Server, ServerState},
  update::Update,
};
use tokio::sync::Mutex;

use crate::{
  cloud::BuildCleanupData,
  connection::PeripheryConnectionArgs,
  periphery::PeripheryClient,
  resource,
  state::{builder_usage_cache, server_status_cache},
};

use super::periphery_client;

pub const AWS_BUILDER_REMOVED: &str =
  "AWS EC2 builders are no longer supported by Deploy Monitor. Use a connected Server or URL builder.";

#[instrument(
  "ConnectBuilderPeriphery",
  skip_all,
  fields(
    resource_name,
    builder_id = builder.id,
    update_id = update.as_ref().map(|u| u.id.as_str())
  )
)]
pub async fn connect_builder_periphery(
  resource_name: String,
  _version: Option<Version>,
  builder: Builder,
  update: Option<&mut Update>,
) -> anyhow::Result<(PeripheryClient, BuildCleanupData)> {
  match builder.config {
    BuilderConfig::Aws(_) => Err(anyhow!(AWS_BUILDER_REMOVED)),
    BuilderConfig::Url(config) => {
      if config.address.is_empty() {
        return Err(anyhow!(
          "Builder has not yet configured an address"
        ));
      }
      // Builder id no good because it may be active for multiple connections.
      let periphery = PeripheryClient::new(
        PeripheryConnectionArgs::from_url_builder(
          &ObjectId::new().to_hex(),
          &config,
        ),
        config.insecure_tls,
      )
      .await?;
      // Poll for connection to be estalished
      let mut err = None;
      for _ in 0..10 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        match periphery
          .health_check()
          .await
          .context("Url Builder failed health check")
        {
          Ok(_) => return Ok((periphery, BuildCleanupData::Url)),
          Err(e) => err = Some(e),
        };
      }
      Err(err.context("Missing error")?)
    }
    BuilderConfig::Server(config) => {
      if config.server_ids.is_empty() {
        return Err(anyhow!(
          "Server Builder has no configured Servers"
        ));
      }

      // Short path for single configured builder
      if config.server_ids.len() == 1 {
        let server =
          resource::get::<Server>(&config.server_ids[0]).await?;
        let periphery = periphery_client(&server).await?;
        return Ok((periphery, BuildCleanupData::Server(None)));
      }

      // Get filtered list of available Servers
      let server_status_cache = server_status_cache();
      let available_server_ids = config
        .server_ids
        .iter()
        .map(|server_id| async move {
          server_status_cache
            .get(server_id)
            .await
            .map(|s| matches!(s.state, ServerState::Ok))
            .unwrap_or_default()
            .then_some(server_id)
        })
        .collect::<FuturesOrdered<_>>()
        .collect::<Vec<_>>()
        .await
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();

      let selected = builder_usage_cache()
        .get_or_insert_default(&builder.id)
        .await
        .select(&available_server_ids)
        .await
        .context("Server builder has no available servers")?;

      let server = resource::get::<Server>(selected).await?;
      let periphery = periphery_client(&server).await?;
      Ok((periphery, BuildCleanupData::Server(Some(server.id))))
    }
  }
}

#[instrument(
  "CleanupBuilderInstance",
  skip_all,
  fields(update_id = update.id)
)]
pub async fn cleanup_builder_instance(
  periphery: PeripheryClient,
  cleanup_data: BuildCleanupData,
  update: &mut Update,
) {
  match cleanup_data {
    BuildCleanupData::Server(None) => {
      // Nothing to clean up
    }
    BuildCleanupData::Server(Some(builder_id)) => {
      // Release periphery (server) id from builder
      builder_usage_cache()
        .get_or_insert_default(&builder_id)
        .await
        .release(&periphery.id)
        .await
    }
    BuildCleanupData::Url => {
      periphery.cleanup().await;
    }
  }
}

#[derive(Default)]
pub struct BuilderUsage(Mutex<HashMap<String, usize>>);

impl BuilderUsage {
  pub async fn select<'a>(
    &self,
    available: &'a [&String],
  ) -> Option<&'a str> {
    let mut lock = self.0.lock().await;
    let selected = *available.iter().min_by_key(|key| {
      lock.get(key.as_str()).copied().unwrap_or(0)
    })?;
    *lock.entry(selected.clone()).or_insert(0) += 1;
    Some(selected.as_str())
  }

  pub async fn release(&self, key: &str) {
    let mut lock = self.0.lock().await;
    if let Some(count) = lock.get_mut(key)
      && *count > 0
    {
      *count -= 1;
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[tokio::test]
  async fn legacy_aws_builder_is_readable_but_cannot_launch() {
    let config: BuilderConfig = serde_json::from_str(
      r#"{"type":"Aws","params":{"region":"us-east-1"}}"#,
    )
    .unwrap();
    let builder = Builder { config, ..Default::default() };
    let result = connect_builder_periphery(
      "legacy".into(), None, builder, None,
    ).await;
    match result {
      Err(error) => assert_eq!(error.to_string(), AWS_BUILDER_REMOVED),
      Ok(_) => panic!("Legacy AWS builder must not launch"),
    }
  }
}
