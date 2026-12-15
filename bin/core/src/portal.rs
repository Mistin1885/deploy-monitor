//! Optional Service Hub metadata. Never calls Service Hub or Cloudflare.
use anyhow::{bail, Context};
use database::{bson::{doc, oid::ObjectId}, mungos::find::find_collect};
use komodo_client::entities::{
    stack::{DEFAULT_PORTAL_MAX_BODY_SIZE, PartialStackConfig, PortalAccessMode, Stack},
    user::User,
};
use std::collections::HashSet;
use crate::state::db_client;

pub fn dns_label(value: &str) -> bool {
    !value.is_empty() && value.len() <= 63
        && value.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        && value.as_bytes()[0] != b'-' && !value.ends_with('-')
}
pub fn base_domain() -> Option<String> {
    let value = std::env::var("PORTAL_BASE_DOMAIN").ok()?.trim().trim_end_matches('.').to_ascii_lowercase();
    (value.len() <= 253 && value.contains('.') && value.split('.').all(dns_label)).then_some(value)
}
pub fn public_url(domain: Option<&str>, label: &str) -> Option<String> {
    let domain = domain?;
    (dns_label(label) && label.len() + 1 + domain.len() <= 253).then(|| format!("https://{label}.{domain}"))
}

pub fn body_limit(value: &str) -> bool {
    if !value.is_ascii() || value.len() < 2 || value.len() > 7 { return false; }
    let (number, unit) = value.split_at(value.len()-1);
    let multiplier: u64 = match unit { "k" => 1024, "m" => 1024*1024, "g" => 1024*1024*1024, _ => return false };
    !number.starts_with('0') && number.bytes().all(|c| c.is_ascii_digit())
        && number.parse::<u64>().ok().and_then(|n| n.checked_mul(multiplier)).is_some_and(|n| n >= 1024 && n <= 100*1024*1024*1024)
}

pub fn body_limit_or_default(value: &str) -> &str {
    let value = value.trim();
    if value.is_empty() {
        DEFAULT_PORTAL_MAX_BODY_SIZE
    } else {
        value
    }
}

pub async fn validate_config(id: Option<&str>, config: &mut PartialStackConfig, user: &User) -> anyhow::Result<()> {
    if let Some(limit) = &mut config.portal_max_body_size {
        *limit = body_limit_or_default(limit).to_ascii_lowercase();
        if !body_limit(limit) { bail!("Gateway upload limit must be 1k–100g using k, m or g (default 1g); unlimited is not supported."); }
    }
    let previous = match id { Some(id) => Some(crate::resource::get::<Stack>(id).await?), None => None };
    if config.gateway_only == Some(false) {
        bail!("Gateway-only networking is enforced for every deployment and cannot be disabled.");
    }
    config.gateway_only = Some(true);
    if let Some(ports) = &config.port_overrides {
        if ports.iter().any(|p| (9000..=9100).contains(&p.published)) {
            bail!("Host ports 9000–9100 are reserved for the gateway. Choose another host port; container target ports are unrestricted.");
        }
    }
    if let Some(names) = &config.hub_notify_services {
        if names.len() > 64 || names.iter().any(|n| n.is_empty() || n.len() > 128 || !n.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))) {
            bail!("Select valid Compose services for internal Hub notifications");
        }
        if names.iter().collect::<HashSet<_>>().len() != names.len() { bail!("Duplicate notification service"); }
    }
    if let Some(endpoints) = &mut config.portal_endpoints {
        if endpoints.len() > 32 { bail!("At most 32 portal endpoints are allowed"); }
        let mut labels = HashSet::new(); let mut ids = HashSet::new(); let mut primary = false;
        for ep in endpoints {
            ep.subdomain = ep.subdomain.trim().to_ascii_lowercase();
            if ep.endpoint_id.is_empty() { ep.endpoint_id = uuid::Uuid::new_v4().to_string(); }
            if uuid::Uuid::parse_str(&ep.endpoint_id).is_err() || !ids.insert(ep.endpoint_id.clone()) { bail!("Invalid or duplicate portal endpoint ID"); }
            if ep.name.len() > 160 || ep.service.is_empty() || ep.service.len() > 128 || !ep.service.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c)) || ep.target_port == 0 || !["http", "https"].contains(&ep.scheme.as_str()) { bail!("Choose a Compose service, a valid target port and http/https scheme"); }
            if ep.primary && primary { bail!("Only one primary portal endpoint is allowed"); } primary |= ep.primary;
            if !ep.subdomain.is_empty() {
                if !dns_label(&ep.subdomain) || ["hub", "www", "api", "admin", "localhost", "service-hub-notify"].contains(&ep.subdomain.as_str()) { bail!("Invalid or reserved sub-domain; use one lowercase DNS label"); }
                if !labels.insert(ep.subdomain.clone()) { bail!("Duplicate portal sub-domain"); }
                let mut query = doc! {"config.portal_endpoints.subdomain": &ep.subdomain};
                if let Some(id) = id { query.insert("_id", doc! {"$ne": ObjectId::parse_str(id)?}); }
                if db_client().stacks.find_one(query).await?.is_some() { bail!("Portal sub-domain is already reserved by another deployment"); }
                if let Some(domain) = base_domain() { if public_url(Some(&domain), &ep.subdomain).is_none() { bail!("Portal hostname is too long"); } }
            }
            if ep.access_mode == PortalAccessMode::Public && !user.admin {
                let unchanged = previous.as_ref().is_some_and(|s| s.config.portal_endpoints.iter().any(|old| old == ep));
                if !unchanged { bail!("Only an admin may create or change a public portal route"); }
            }
        }
    }
    config.portal_subdomains = Some(config.portal_endpoints.as_ref()
        .or_else(|| previous.as_ref().map(|s| &s.config.portal_endpoints))
        .into_iter().flatten().filter(|ep| !ep.subdomain.is_empty()).map(|ep| ep.subdomain.clone()).collect());
    Ok(())
}

pub async fn inventory() -> anyhow::Result<Vec<Stack>> {
    find_collect(&db_client().stacks, None, None).await.context("Could not read complete portal catalog")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn upload_limits_are_bounded_and_cannot_inject_config() {
        for value in ["1k", "512m", "1g", "100g", "1024m"] { assert!(body_limit(value)); }
        for value in ["", "0", "0g", "01g", "101g", "1.5g", "1g;return 200", "1\ng", "1G"] { assert!(!body_limit(value)); }
        let old: komodo_client::entities::stack::StackConfig = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(old.portal_max_body_size, "1g");
    }
    #[test]
    fn blank_upload_limits_use_the_default_without_overriding_custom_limits() {
        for (input, expected) in [("", "1g"), (" \t", "1g"), ("512m", "512m"), ("0g", "0g")] {
            assert_eq!(body_limit_or_default(input), expected);
        }
    }
    #[test] fn labels_and_urls_cannot_inject_routes() {
        for label in ["", "a.b", "-a", "a-", "A", "a/b", "x;return 200", "*"] { assert!(!dns_label(label)); }
        assert!(dns_label("report-2"));
        assert_eq!(public_url(Some("example.com"), "report").as_deref(), Some("https://report.example.com"));
        assert_eq!(public_url(None, "report"), None);
    }
}
