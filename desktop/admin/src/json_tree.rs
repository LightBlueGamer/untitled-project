use eframe::egui;
use serde::{
    Deserialize,
    de::{MapAccess, Visitor},
};
use serde_json::value::RawValue;
use std::{collections::HashSet, fmt};

#[derive(Clone)]
pub enum Node {
    Object(Vec<(String, Node)>),
    Array(Vec<Node>),
    String(String),
    Number(String),
    Bool(bool),
    Null,
}

struct ObjectEntries(Vec<(String, Box<RawValue>)>);

impl<'de> Deserialize<'de> for ObjectEntries {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Entries;
        impl<'de> Visitor<'de> for Entries {
            type Value = ObjectEntries;
            fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
                formatter.write_str("JSON object")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
                let mut entries = Vec::new();
                while let Some(entry) = map.next_entry()? {
                    entries.push(entry);
                }
                Ok(ObjectEntries(entries))
            }
        }
        deserializer.deserialize_map(Entries)
    }
}

impl Node {
    pub fn parse(source: &str) -> Result<Self, String> {
        Self::parse_at(source, 0)
    }

    fn parse_at(source: &str, depth: usize) -> Result<Self, String> {
        if depth > 64 {
            return Err("JSON is too deeply nested (maximum 64).".into());
        }
        let raw: Box<RawValue> = serde_json::from_str(source).map_err(|e| e.to_string())?;
        let source = raw.get();
        Ok(match source.as_bytes()[0] {
            b'{' => {
                let entries: ObjectEntries =
                    serde_json::from_str(source).map_err(|e| e.to_string())?;
                Self::Object(
                    entries
                        .0
                        .into_iter()
                        .map(|(key, value)| Ok((key, Self::parse_at(value.get(), depth + 1)?)))
                        .collect::<Result<_, String>>()?,
                )
            }
            b'[' => {
                let entries: Vec<Box<RawValue>> =
                    serde_json::from_str(source).map_err(|e| e.to_string())?;
                Self::Array(
                    entries
                        .into_iter()
                        .map(|value| Self::parse_at(value.get(), depth + 1))
                        .collect::<Result<_, _>>()?,
                )
            }
            b'"' => Self::String(serde_json::from_str(source).map_err(|e| e.to_string())?),
            b't' => Self::Bool(true),
            b'f' => Self::Bool(false),
            b'n' => Self::Null,
            _ => Self::Number(source.into()),
        })
    }

    pub fn serialize(&self, reject_duplicates: bool) -> Result<String, String> {
        let string = |s: &str| serde_json::to_string(s).map_err(|e| e.to_string());
        Ok(match self {
            Self::Object(entries) => {
                let mut keys = HashSet::new();
                let mut output = Vec::new();
                for (key, value) in entries {
                    if reject_duplicates && !keys.insert(key) {
                        return Err(format!("Duplicate JSONB object key: {key}"));
                    }
                    output.push(format!(
                        "{}:{}",
                        string(key)?,
                        value.serialize(reject_duplicates)?
                    ));
                }
                format!("{{{}}}", output.join(","))
            }
            Self::Array(entries) => format!(
                "[{}]",
                entries
                    .iter()
                    .map(|n| n.serialize(reject_duplicates))
                    .collect::<Result<Vec<_>, _>>()?
                    .join(",")
            ),
            Self::String(value) => string(value)?,
            Self::Number(value) => {
                let raw: Box<RawValue> =
                    serde_json::from_str(value).map_err(|e| format!("Invalid JSON number: {e}"))?;
                if !raw
                    .get()
                    .as_bytes()
                    .first()
                    .is_some_and(|b| *b == b'-' || b.is_ascii_digit())
                {
                    return Err("Invalid JSON number.".into());
                }
                if raw.get() != value {
                    return Err("JSON number cannot contain surrounding whitespace.".into());
                }
                value.clone()
            }
            Self::Bool(value) => value.to_string(),
            Self::Null => "null".into(),
        })
    }

    fn kind(&self) -> &'static str {
        match self {
            Self::Object(_) => "object",
            Self::Array(_) => "array",
            Self::String(_) => "string",
            Self::Number(_) => "number",
            Self::Bool(_) => "boolean",
            Self::Null => "null",
        }
    }

    pub fn ui(&mut self, ui: &mut egui::Ui, editable: bool, depth: usize) -> bool {
        let mut changed = false;
        ui.add_enabled_ui(editable, |ui| {
            egui::ComboBox::from_id_salt("replace-type")
                .selected_text(self.kind())
                .show_ui(ui, |ui| {
                    ui.label("Replace value (discards current contents):");
                    for kind in ["object", "array", "string", "number", "boolean", "null"] {
                        if kind != self.kind() && ui.button(kind).clicked() {
                            *self = match kind {
                                "object" => Self::Object(Vec::new()),
                                "array" => Self::Array(Vec::new()),
                                "string" => Self::String(String::new()),
                                "number" => Self::Number("0".into()),
                                "boolean" => Self::Bool(false),
                                _ => Self::Null,
                            };
                            changed = true;
                            ui.close();
                        }
                    }
                });
        });
        match self {
            Self::Object(entries) => {
                egui::CollapsingHeader::new(format!("object ({})", entries.len()))
                    .id_salt("children")
                    .default_open(depth == 0)
                    .show(ui, |ui| {
                        let mut remove = None;
                        for (i, (key, value)) in entries.iter_mut().enumerate() {
                            ui.push_id(i, |ui| {
                                ui.horizontal(|ui| {
                                    changed |= ui
                                        .add_enabled(editable, egui::TextEdit::singleline(key))
                                        .changed();
                                    if editable && ui.button("Remove subtree").clicked() {
                                        remove = Some(i);
                                    }
                                });
                                changed |= value.ui(ui, editable, depth + 1);
                                ui.separator();
                            });
                        }
                        if let Some(i) = remove {
                            entries.remove(i);
                            changed = true;
                        }
                        if depth < 64 && editable && ui.button("Add property").clicked() {
                            entries.push((String::new(), Self::String(String::new())));
                            changed = true;
                        }
                    });
            }
            Self::Array(entries) => {
                egui::CollapsingHeader::new(format!("array ({})", entries.len()))
                    .id_salt("children")
                    .default_open(depth == 0)
                    .show(ui, |ui| {
                        let mut remove = None;
                        for (i, value) in entries.iter_mut().enumerate() {
                            ui.push_id(i, |ui| {
                                ui.horizontal(|ui| {
                                    ui.label(format!("[{i}]"));
                                    if editable && ui.button("Remove subtree").clicked() {
                                        remove = Some(i);
                                    }
                                });
                                changed |= value.ui(ui, editable, depth + 1);
                            });
                        }
                        if let Some(i) = remove {
                            entries.remove(i);
                            changed = true;
                        }
                        if depth < 64 && editable && ui.button("Add item").clicked() {
                            entries.push(Self::String(String::new()));
                            changed = true;
                        }
                    });
            }
            Self::String(value) | Self::Number(value) => {
                changed |= ui
                    .add_enabled(editable, egui::TextEdit::multiline(value).desired_rows(1))
                    .changed();
            }
            Self::Bool(value) => {
                changed |= ui
                    .add_enabled(editable, egui::Checkbox::new(value, "true"))
                    .changed();
            }
            Self::Null => {
                ui.label("JSON null");
            }
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_precise_numbers_and_duplicate_json_keys() {
        let source = r#"{"x":[900719925474099312345,0.1234567890123456789,-1.2e+400],"x":null}"#;
        let node = Node::parse(source).unwrap();
        assert_eq!(node.serialize(false).unwrap(), source);
        assert!(node.serialize(true).unwrap_err().contains("Duplicate"));
        assert!(Node::Number("1,2".into()).serialize(false).is_err());
        assert!(Node::Number("true".into()).serialize(false).is_err());
        assert!(Node::parse(r#"{"x":01}"#).is_err());
    }

    #[test]
    fn validates_nested_jsonb_keys_and_edits_without_float_rounding() {
        let mut node = Node::parse(r#"[{"amount":900719925474099312345}]"#).unwrap();
        if let Node::Array(values) = &mut node
            && let Node::Object(entries) = &mut values[0]
        {
            entries[0].1 = Node::Number("123456789012345678901".into());
        }
        assert_eq!(
            node.serialize(true).unwrap(),
            r#"[{"amount":123456789012345678901}]"#
        );
        assert!(
            Node::parse(r#"[{"x":1,"x":2}]"#)
                .unwrap()
                .serialize(true)
                .is_err()
        );
    }
}
