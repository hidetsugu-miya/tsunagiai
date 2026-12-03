# Limits

- One statement: SELECT, WITH, SHOW, EXPLAIN, DESC or DESCRIBE, without INTO.
- 200 rows, 1 MiB and 30 seconds. A long value is cut at 200 characters.
- A closed connection may take 190 seconds to open.
- With hidden columns, expressions and the columns of a view, a CTE, a subquery or a UNION answer ＊＊＊. The one exception is a plain `SELECT COUNT(*) FROM …` (an alias, WHERE, JOIN and GROUP BY are fine): its number is shown, but not when it has a second column, a WITH, a subquery, UNION, EXCEPT or INTERSECT, or when it counts a column (`COUNT(email)`). Select ids (200 rows at most) and count them, or give the owner the statement to run.
