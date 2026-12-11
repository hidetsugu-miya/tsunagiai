# Limits

- One statement: SELECT, WITH, SHOW, EXPLAIN, DESC or DESCRIBE, without INTO.
- 200 rows, 1 MiB and 30 seconds. A long value is cut at 200 characters.
- A closed connection may take 190 seconds to open.
- With hidden columns, expressions and the columns of a view, a CTE, a subquery or a UNION answer ＊＊＊. Exceptions whose values are shown:
  - Counts and literals in a `SELECT` or `WITH … SELECT`: `COUNT(*)`, `COUNT(1)`, `COUNT(col)`, `COUNT(DISTINCT …)`, conditional `SUM`/`COUNT` of `CASE WHEN … THEN 0|1|NULL [ELSE 0|1|NULL] END` or `IF(…, 0|1|NULL, 0|1|NULL)`, single-column scalar count subqueries, and a string, number, `NULL`, `TRUE` or `FALSE` that the statement writes itself (multiple columns, aliases, DISTINCT/ALL, WHERE, JOIN, GROUP BY, CTEs and subqueries are fine). A `UNION`/`EXCEPT`/`INTERSECT` shows a column only when every branch shows it there, so `SELECT 'a' AS t, COUNT(*) FROM x UNION ALL SELECT 'b', COUNT(*) FROM y` answers both columns, and a branch that gives a column's value (`SELECT email …`) keeps that column ＊＊＊. Wildcards like `*`/`t.*`, a hidden column and an expression over it (`MAX(email)`, `COUNT(*) + 1`), and a branch in parentheses, `TABLE` or `VALUES` stay ＊＊＊.
  - The statistics of one shown table of `information_schema`, such as `SELECT table_name, table_rows, ROUND((data_length + index_length) / 1024 / 1024, 2) AS mb FROM information_schema.tables WHERE table_schema = 'shop'`: that table alone (an alias is fine, no JOIN, comma or subquery), and only `ROUND`, `FLOOR`, `CEIL`, `CEILING`, `TRUNCATE`, `ABS`, `SUM`, `AVG`, `MIN`, `MAX`, `COUNT`, `IFNULL` and `COALESCE` called, written with the `(` straight after the name (no `@`, no `?`).
  - Tabular `EXPLAIN SELECT …` / `EXPLAIN WITH …` (and `EXPLAIN FORMAT=TRADITIONAL`); `EXPLAIN ANALYZE` and `FORMAT=TREE/JSON` stay ＊＊＊.
  - `SHOW CREATE TABLE` (its DDL is not cut at 200 characters).
  - `SHOW TABLE STATUS [FROM db] [LIKE '…' | WHERE …]`.
  For anything else, select ids (200 rows at most) and count them, or give the owner the statement to run.
