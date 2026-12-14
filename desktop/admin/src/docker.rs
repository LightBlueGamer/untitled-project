use crate::ssh::{Connection, quote};
use serde::Deserialize;
use serde_json::Value;

#[derive(Clone, Deserialize)]
pub struct Container {
    #[serde(rename = "ID")]
    pub id: String,
    #[serde(rename = "Service")]
    pub service: String,
    #[serde(rename = "Name")]
    pub name: String,
    #[serde(rename = "State")]
    pub state: String,
}

pub fn json_lines<T: serde::de::DeserializeOwned>(source: &str) -> Result<Vec<T>, String> {
    let source = source.trim();
    if source.starts_with('[') {
        serde_json::from_str(source).map_err(|e| e.to_string())
    } else {
        source
            .lines()
            .filter(|line| !line.trim().is_empty())
            .map(|line| serde_json::from_str(line).map_err(|e| e.to_string()))
            .collect()
    }
}

pub fn inventory(connection: &Connection) -> Result<Vec<Container>, String> {
    let containers: Vec<Container> =
        json_lines(&connection.run("docker compose ps --all --format json", None)?)?;
    for container in &containers {
        if !(12..=64).contains(&container.id.len())
            || !container.id.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("Invalid Docker container ID.".into());
        }
    }
    Ok(containers)
}

pub fn stats_command(containers: &[Container]) -> Option<String> {
    if containers.is_empty() {
        return None;
    }
    Some(format!(
        "docker stats --all --format '{{{{json .}}}}' {}",
        containers
            .iter()
            .map(|c| c.id.as_str())
            .collect::<Vec<_>>()
            .join(" ")
    ))
}

pub fn events_command(project: &str, since: u64) -> String {
    format!(
        "docker events --since {since} --filter type=container --filter {} --filter label=com.docker.compose.oneoff=False --filter event=create --filter event=start --filter event=die --filter event=destroy --filter event=rename --filter event=update --format '{{{{json .}}}}'",
        quote(&format!("label=com.docker.compose.project={project}"))
    )
}

pub fn disk(connection: &Connection, containers: &[Container]) -> Result<Value, String> {
    let mut result = serde_json::Map::new();
    for container in containers {
        let source = connection.run(
            &format!(
                "docker inspect --size --format '{{{{json .}}}}' {}",
                container.id
            ),
            None,
        )?;
        let item: Value = serde_json::from_str(&source)
            .map_err(|e| format!("Invalid Docker inspect response: {e}"))?;
        let mut mounts = Vec::new();
        let entries = item["Mounts"]
            .as_array()
            .ok_or("Docker inspect did not return mounts")?;
        for mount in entries {
            if !matches!(mount["Type"].as_str(), Some("volume" | "bind")) {
                continue;
            }
            let destination = mount["Destination"]
                .as_str()
                .ok_or("Invalid Docker mount")?;
            if !destination.starts_with('/') || destination.chars().any(char::is_control) {
                return Err("Invalid Docker mount path".into());
            }
            let measurement = if container.state == "running" {
                connection
                    .run(
                        &format!(
                            "docker exec {} du -sk -- {}",
                            container.id,
                            quote(destination)
                        ),
                        None,
                    )
                    .and_then(|text| {
                        text.split_whitespace()
                            .next()
                            .ok_or("Missing disk size")?
                            .parse::<u64>()
                            .map_err(|e| e.to_string())?
                            .checked_mul(1024)
                            .ok_or("Disk size overflow".into())
                    })
            } else {
                Err("Container is not running".into())
            };
            mounts.push(match measurement {
                Ok(bytes) => serde_json::json!({"destination": destination, "bytes": bytes}),
                Err(error) => serde_json::json!({"destination": destination, "error": error}),
            });
        }
        let bytes = item["SizeRw"].as_u64().ok_or_else(|| {
            format!(
                "Docker did not provide a writable-layer size for {}.",
                container.name
            )
        })?;
        result.insert(
            container.id.clone(),
            serde_json::json!({"bytes": bytes, "mounts": mounts}),
        );
    }
    Ok(Value::Object(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_compose_array_and_json_lines() {
        let row =
            r#"{"ID":"abcdef123456","Service":"api","Name":"project-api-1","State":"running"}"#;
        assert_eq!(
            json_lines::<Container>(&format!("[{row}]")).unwrap().len(),
            1
        );
        assert_eq!(
            json_lines::<Container>(&format!("{row}\n{row}\n"))
                .unwrap()
                .len(),
            2
        );
        assert!(json_lines::<Container>("not json").is_err());
        assert!(stats_command(&[]).is_none());
    }
}
