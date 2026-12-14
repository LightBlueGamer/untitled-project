use crate::json_tree::Node;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Clone, Deserialize)]
pub struct Table {
    pub schema: String,
    pub name: String,
}

#[derive(Clone, Deserialize)]
pub struct Column {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub primary: bool,
    pub generated: bool,
    pub nullable: bool,
}

#[derive(Deserialize)]
pub struct Page {
    pub columns: Vec<Column>,
    pub rows: Vec<Vec<Option<String>>>,
    pub more: bool,
}

pub struct Field {
    pub raw: String,
    pub null: bool,
    pub tree: Option<Node>,
    pub changed: bool,
    pub warning: Option<String>,
}

impl Field {
    pub fn new(column: &Column, value: &Option<String>) -> Self {
        let raw = value.clone().unwrap_or_default();
        let parsed = if matches!(column.kind.as_str(), "json" | "jsonb") {
            Some(Node::parse(value.as_deref().unwrap_or("null")))
        } else {
            None
        };
        let (tree, warning) = match parsed {
            Some(Ok(tree)) => (Some(tree), None),
            Some(Err(error)) => (
                None,
                Some(format!(
                    "JSON tree unavailable: {error}. Edit the raw value."
                )),
            ),
            None => (None, None),
        };
        Self {
            raw,
            null: value.is_none(),
            tree,
            changed: false,
            warning,
        }
    }

    pub fn value(
        &self,
        column: &Column,
        original: &Option<String>,
    ) -> Result<Option<String>, String> {
        if self.null {
            return Ok(None);
        }
        if !self.changed && original.is_some() {
            return Ok(original.clone());
        }
        let source = match &self.tree {
            Some(tree) => tree.serialize(column.kind == "jsonb")?,
            None => self.raw.clone(),
        };
        if matches!(column.kind.as_str(), "json" | "jsonb") {
            Node::parse(&source)?.serialize(column.kind == "jsonb")?;
        }
        Ok(Some(source))
    }
}

pub struct Editor {
    pub original: Vec<Option<String>>,
    pub fields: Vec<Field>,
}

impl Editor {
    pub fn new(columns: &[Column], row: &[Option<String>]) -> Result<Self, String> {
        if columns.len() != row.len() {
            return Err("Invalid row shape from server".into());
        }
        Ok(Self {
            original: row.to_vec(),
            fields: columns
                .iter()
                .zip(row)
                .map(|(c, v)| Field::new(c, v))
                .collect(),
        })
    }

    pub fn dirty(&self) -> bool {
        self.fields
            .iter()
            .zip(&self.original)
            .any(|(f, original)| f.changed || f.null != original.is_none())
    }

    pub fn update(&self, table: &Table, columns: &[Column]) -> Result<Value, String> {
        let values = self
            .fields
            .iter()
            .zip(columns)
            .zip(&self.original)
            .map(|((field, column), original)| field.value(column, original))
            .collect::<Result<Vec<_>, _>>()?;
        if values == self.original {
            return Err("No changes to save.".into());
        }
        for (i, column) in columns.iter().enumerate() {
            if (column.primary || column.generated) && values[i] != self.original[i] {
                return Err("Primary and generated columns cannot be edited.".into());
            }
        }
        if !columns.iter().any(|c| c.primary) {
            return Err("Tables without a primary key are read-only.".into());
        }
        Ok(json!({
            "action": "update", "schema": table.schema, "table": table.name,
            "original": self.original, "values": values,
            "columns": columns.iter().map(|c| &c.name).collect::<Vec<_>>(),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn columns() -> Vec<Column> {
        vec![
            Column {
                name: "id".into(),
                kind: "text".into(),
                primary: true,
                generated: false,
                nullable: false,
            },
            Column {
                name: "data".into(),
                kind: "jsonb".into(),
                primary: false,
                generated: false,
                nullable: true,
            },
        ]
    }

    #[test]
    fn preserves_original_json_text_for_optimistic_concurrency_and_sql_null() {
        let columns = columns();
        let row = vec![
            Some("123".into()),
            Some("{ \"n\": 900719925474099312345 }".into()),
        ];
        let mut editor = Editor::new(&columns, &row).unwrap();
        assert!(!editor.dirty());
        assert_eq!(
            editor.fields[1].value(&columns[1], &row[1]).unwrap(),
            row[1]
        );
        editor.fields[1].null = true;
        assert!(editor.dirty());
        let request = editor
            .update(
                &Table {
                    schema: "public".into(),
                    name: "players".into(),
                },
                &columns,
            )
            .unwrap();
        assert_eq!(request["original"][1], row[1].as_deref().unwrap());
        assert!(request["values"][1].is_null());
        assert_eq!(request["columns"], json!(["id", "data"]));
    }
}
