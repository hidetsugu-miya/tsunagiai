# Limits

- One statement: SELECT, WITH, SHOW, EXPLAIN, DESC or DESCRIBE, without INTO.
- 200 rows, 1 MiB and 30 seconds. A long value is cut at 200 characters.
- A closed connection may take 190 seconds to open.
- With hidden columns, expressions such as COUNT(*) and the columns of a view, a CTE, a subquery or a UNION answer ＊＊＊. Select ids (200 rows at most) and count them, or give the owner the statement to run.
