//! Keep rendered Compose credentials out of persisted execution evidence.

use komodo_client::entities::EnvironmentVar;
use serde_yaml_ng::Value;

pub fn environment_replacers(environment: &[EnvironmentVar]) -> Vec<(String, String)> {
  let mut values = Vec::new();
  for env in environment {
    let key = env.variable.to_ascii_uppercase();
    if !["PASSWORD", "PASSWD", "SECRET", "TOKEN", "API_KEY", "PRIVATE_KEY", "CREDENTIAL", "DATABASE_URL", "DSN"]
      .iter().any(|part| key.contains(part)) { continue; }
    let raw = env.value.trim();
    let unquoted = if raw.len() >= 2 && ((raw.starts_with('"') && raw.ends_with('"'))
      || (raw.starts_with('\'') && raw.ends_with('\''))) {
      &raw[1..raw.len().saturating_sub(1)]
    } else { raw };
    for value in [raw.to_string(), unquoted.to_string(), serde_json::from_str::<String>(raw).unwrap_or_default()] {
      if !value.is_empty() { values.push((value, "REDACTED".to_string())); }
    }
  }
  // Replace longer secrets first so overlapping values cannot expose a suffix.
  values.sort_by_key(|(value, _)| std::cmp::Reverse(value.len()));
  values.dedup();
  values
}

pub fn compose_evidence(contents: &str, replacers: &[(String, String)]) -> String {
  let Ok(mut doc) = serde_yaml_ng::from_str::<Value>(contents) else {
    return "Rendered Compose configuration omitted: could not safely redact it.".into();
  };
  if let Some(services) = doc.get_mut("services").and_then(Value::as_mapping_mut) {
    for service in services.values_mut() {
      if let Some(env) = service.get_mut("environment") { redact_values(env); }
      if let Some(args) = service.get_mut("build").and_then(|b| b.get_mut("args")) { redact_values(args); }
    }
  }
  let sanitized = serde_yaml_ng::to_string(&doc).unwrap_or_else(|_| "Rendered Compose configuration omitted.".into());
  svi::replace_in_string(&sanitized, replacers)
}

fn redact_values(value: &mut Value) {
  if let Some(mapping) = value.as_mapping_mut() {
    for value in mapping.values_mut() { *value = Value::String("[REDACTED]".into()); }
  } else {
    *value = Value::String("[REDACTED]".into());
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn protects_plain_environment_and_quoted_values() {
    let env = vec![EnvironmentVar { variable: "NC_ADMIN_PASSWORD".into(), value: "\"space secret\"".into() }];
    let replacers = environment_replacers(&env);
    assert_eq!(svi::replace_in_string("password: space secret", &replacers), "password: <REDACTED>");
  }

  #[test]
  fn hides_rendered_env_and_build_args_without_changing_runtime_config() {
    let source = "services:\n  app:\n    image: example:1\n    ports: ['127.0.0.1:18880:80']\n    environment:\n      NC_ADMIN_PASSWORD: plain-secret\n      UNUSUAL_NAME: another-secret\n    build:\n      args: [HIDDEN=build-secret]\n";
    let safe = compose_evidence(source, &[]);
    for secret in ["plain-secret", "another-secret", "build-secret"] { assert!(!safe.contains(secret)); }
    assert!(safe.contains("18880"));
    assert!(safe.contains("example:1"));
    assert!(source.contains("plain-secret"));
    assert!(!compose_evidence("invalid: [secret", &[]).contains("[secret"));
  }
}
