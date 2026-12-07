import { splitSql } from '../server/sql/split.js'

const cases = [
  ['基础两条', 'SELECT 1; SELECT 2;', 'mysql', 2, ['SELECT 1', 'SELECT 2']],
  ['字符串里的分号', "SELECT ';' AS x;", 'mysql', 1, ["SELECT ';' AS x"]],
  ['DELIMITER $$ 存储过程', `DELIMITER $$
CREATE PROCEDURE p1()
BEGIN
  INSERT INTO t VALUES (1);
  UPDATE t SET a = 2;
END$$
DELIMITER ;
SELECT 1;`, 'mysql', 2, null],
  ['DELIMITER // 函数', `DELIMITER //
CREATE FUNCTION f1(x INT) RETURNS INT
BEGIN
  DECLARE y INT;
  SET y = x + 1;
  RETURN y;
END//
SELECT f1(1);`, 'mysql', 2, null],
  ['DELIMITER 带缩进', `  DELIMITER $$
CREATE PROCEDURE p2() BEGIN SELECT 1; END$$
DELIMITER ;`, 'mysql', 1, null],
  ['DELIMITER 在字符串里不生效', "SELECT 'DELIMITER $$' AS s; SELECT 2;", 'mysql', 2, null],
  ['PG 美元块不受影响', 'CREATE FUNCTION g() RETURNS int AS $$ BEGIN RETURN 1; END $$ LANGUAGE plpgsql; SELECT 2;', 'postgres', 2, null],
  ['空语句与注释', '-- hi\n;  ; SELECT 1 ;  ', 'mysql', 1, ['SELECT 1']],
]

let failed = 0
for (const [name, sql, dialect, expected, expectedContent] of cases) {
  const got = splitSql(sql, dialect)
  let ok = got.length === expected
  let detail = ''

  if (ok && expectedContent) {
    const same = expectedContent.every((text, index) => got[index]?.trim() === text)
    if (!same) {
      ok = false
      detail = `内容不符: ${JSON.stringify(got)}`
    }
  }

  // DELIMITER 场景：不能残留 DELIMITER 关键字
  if (ok && got.some((statement) => /^\s*DELIMITER\b/i.test(statement))) {
    ok = false
    detail = `残留 DELIMITER: ${JSON.stringify(got)}`
  }

  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: 期望 ${expected} 条，实际 ${got.length} 条 ${detail}`)
}

console.log(failed === 0 ? '\n全部通过' : `\n${failed} 项失败`)
process.exit(failed === 0 ? 0 : 1)