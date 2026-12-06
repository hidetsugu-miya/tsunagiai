# Limits

- One statement: SELECT, WITH, SHOW, EXPLAIN, DESC or DESCRIBE, without INTO.
- 200 rows, 1 MiB and 30 seconds. A long value is cut at 200 characters.
- A closed connection may take 190 seconds to open.
- With hidden columns, expressions and the columns of a view, a CTE, a subquery or a UNION answer ＊＊＊. Exceptions whose values are shown:
  - Row-count items in a `SELECT` or `WITH … SELECT` with no top-level `UNION`/`EXCEPT`/`INTERSECT`: `COUNT(*)` / `COUNT(1)`, conditional `SUM`/`COUNT` of `CASE WHEN … THEN 0|1|NULL [ELSE 0|1|NULL] END` or `IF(…, 0|1|NULL, 0|1|NULL)`, and single-column scalar count subqueries (multiple columns, aliases, DISTINCT/ALL, WHERE, JOIN, GROUP BY, CTEs and subqueries are fine; wildcards like `*`/`t.*`, `COUNT(col)`, `COUNT(DISTINCT …)`, non-count columns in compound queries, and top-level set operations stay ＊＊＊).
  - Tabular `EXPLAIN SELECT …` / `EXPLAIN WITH …` (and `EXPLAIN FORMAT=TRADITIONAL`); `EXPLAIN ANALYZE` and `FORMAT=TREE/JSON` stay ＊＊＊.
  - `SHOW CREATE TABLE` (its DDL is not cut at 200 characters).
  For anything else, select ids (200 rows at most) and count them, or give the owner the statement to run.
