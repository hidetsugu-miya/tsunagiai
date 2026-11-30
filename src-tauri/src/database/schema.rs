//! The schema of a database for the completion of the SQL editor (D-6, A-43, #1703): every table with the name and the data type of its columns, in one read of `information_schema.COLUMNS`.
//!
//! The database is a bound value, never put in the SQL text, and every column is cast in the SQL (`CAST … AS CHAR`) so that it decodes on MySQL 5.7, 8.0 and 8.4 alike.
//! The rows come ordered by table and by position, and `group` gathers them by the exact name of the table (the order of the server's collation may put two names that differ in case beside each other, mixed).

use std::collections::HashMap;

use serde::Serialize;
use sqlx::mysql::MySqlConnection;
#[cfg(test)]
use ts_rs::TS;

/// The table, the name and the data type of each column of the database bound to the `?`, table by table in the order of the columns (a view is among them).
const COLUMNS: &str =
    "SELECT CAST(TABLE_NAME AS CHAR), CAST(COLUMN_NAME AS CHAR), CAST(DATA_TYPE AS CHAR) \
FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME, ORDINAL_POSITION";

type ColumnRow = (String, String, String);

/// A column of a table as the completion lists it: its name and its data type (`bigint`, `varchar`).
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
#[serde(rename_all = "camelCase")]
pub struct DatabaseSchemaColumn {
    pub name: String,
    pub data_type: String,
}

/// A table (or a view) of the database with its columns in the order of the table.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct DatabaseSchemaTable {
    pub name: String,
    pub columns: Vec<DatabaseSchemaColumn>,
}

/// The tables of a database, in the order the server gave them.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(test, derive(TS))]
#[cfg_attr(test, ts(export, export_to = crate::BINDINGS))]
pub struct DatabaseSchema {
    pub tables: Vec<DatabaseSchemaTable>,
}

/// The rows gathered into tables, by the exact name of the table, in the order each name first came.
fn group(rows: Vec<ColumnRow>) -> DatabaseSchema {
    let mut at: HashMap<String, usize> = HashMap::new();
    let mut tables: Vec<DatabaseSchemaTable> = Vec::new();
    for (table, name, data_type) in rows {
        let index = *at.entry(table.clone()).or_insert_with(|| {
            tables.push(DatabaseSchemaTable {
                name: table,
                columns: Vec::new(),
            });
            tables.len() - 1
        });
        tables[index]
            .columns
            .push(DatabaseSchemaColumn { name, data_type });
    }
    DatabaseSchema { tables }
}

/// The schema of `database` on the session.
pub async fn read(
    connection: &mut MySqlConnection,
    database: &str,
) -> Result<DatabaseSchema, sqlx::Error> {
    let rows = sqlx::query_as::<_, ColumnRow>(COLUMNS)
        .bind(database)
        .fetch_all(&mut *connection)
        .await?;
    Ok(group(rows))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(table: &str, name: &str, data_type: &str) -> ColumnRow {
        (table.to_owned(), name.to_owned(), data_type.to_owned())
    }

    #[test]
    fn the_database_is_a_bound_value_and_not_put_in_the_text() {
        assert!(COLUMNS.contains("TABLE_SCHEMA = ?"));
        assert_eq!(COLUMNS.matches('?').count(), 1);
    }

    #[test]
    fn the_columns_are_read_in_the_order_of_their_table_and_every_one_is_cast() {
        assert!(COLUMNS.contains("ORDER BY TABLE_NAME, ORDINAL_POSITION"));
        assert_eq!(COLUMNS.matches("CAST(").count(), 3);
        for word in ["STATISTICS", "KEY_COLUMN_USAGE", "TRIGGERS", "REFERENTIAL"] {
            assert!(!COLUMNS.contains(word), "{word}");
        }
    }

    #[test]
    fn the_rows_are_gathered_into_tables_with_their_columns_in_order() {
        let schema = group(vec![
            row("orders", "id", "bigint"),
            row("orders", "user_id", "bigint"),
            row("users", "id", "bigint"),
            row("users", "email", "varchar"),
        ]);
        assert_eq!(
            schema,
            DatabaseSchema {
                tables: vec![
                    DatabaseSchemaTable {
                        name: "orders".to_owned(),
                        columns: vec![
                            DatabaseSchemaColumn {
                                name: "id".to_owned(),
                                data_type: "bigint".to_owned()
                            },
                            DatabaseSchemaColumn {
                                name: "user_id".to_owned(),
                                data_type: "bigint".to_owned()
                            },
                        ],
                    },
                    DatabaseSchemaTable {
                        name: "users".to_owned(),
                        columns: vec![
                            DatabaseSchemaColumn {
                                name: "id".to_owned(),
                                data_type: "bigint".to_owned()
                            },
                            DatabaseSchemaColumn {
                                name: "email".to_owned(),
                                data_type: "varchar".to_owned()
                            },
                        ],
                    },
                ],
            }
        );
    }

    #[test]
    fn two_names_that_differ_in_case_stay_two_tables_even_when_their_rows_are_mixed() {
        let schema = group(vec![
            row("Users", "id", "int"),
            row("users", "id", "bigint"),
            row("Users", "name", "varchar"),
            row("users", "email", "varchar"),
        ]);
        let names: Vec<&str> = schema.tables.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names, ["Users", "users"]);
        let columns = |t: &DatabaseSchemaTable| -> Vec<String> {
            t.columns.iter().map(|c| c.name.clone()).collect()
        };
        assert_eq!(columns(&schema.tables[0]), ["id", "name"]);
        assert_eq!(columns(&schema.tables[1]), ["id", "email"]);
    }

    #[test]
    fn a_database_with_no_column_has_no_table() {
        assert_eq!(group(Vec::new()), DatabaseSchema { tables: Vec::new() });
    }
}
