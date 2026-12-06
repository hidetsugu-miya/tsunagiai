# Limits

- One statement: SELECT, WITH, SHOW, EXPLAIN, DESC or DESCRIBE, without INTO.
- 200 rows, 1 MiB and 30 seconds. A long value is cut at 200 characters.
- A closed connection may take 190 seconds to open.
- With hidden columns, expressions and the columns of a view, a CTE, a subquery or a UNION answer ＊＊＊. Exceptions whose values are shown:
  - `COUNT(*)` / `COUNT(1)` items in a plain `SELECT … FROM …` (multiple columns, aliases, DISTINCT/ALL, WHERE, JOIN and GROUP BY are fine; wildcards like `*`/`t.*`, WITH, subqueries, UNION/EXCEPT/INTERSECT, and column counts like `COUNT(email)` stay ＊＊＊).
  - Tabular `EXPLAIN SELECT …` / `EXPLAIN WITH …` (and `EXPLAIN FORMAT=TRADITIONAL`); `EXPLAIN ANALYZE` and `FORMAT=TREE/JSON` stay ＊＊＊.
  - `SHOW CREATE TABLE` (its DDL is not cut at 200 characters).
  For anything else, select ids (200 rows at most) and count them, or give the owner the statement to run.
