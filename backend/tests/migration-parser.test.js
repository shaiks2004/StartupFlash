const fs = require("node:fs/promises")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const assert = require("node:assert/strict")
const {
  parseCreateTable,
  parseInsert,
  parseMysqlValue,
  readSqlStatements
} = require("../../migration/scripts/mysql-dump-parser")
const { parsePhpSerialized } = require("../../migration/scripts/php-serialization")

test("parses CREATE TABLE column names and multi-row INSERT values", () => {
  const create = parseCreateTable("CREATE TABLE `wp_posts` (`ID` bigint, `post_title` text, PRIMARY KEY (`ID`)) ENGINE=InnoDB")
  const insert = parseInsert(
    "INSERT INTO `wp_posts` (`ID`, `post_title`) VALUES (1, 'Founder''s story'), (2, 'escaped \\' quote')",
    new Map([["wp_posts", create.columns]])
  )
  assert.deepEqual(create.columns, ["ID", "post_title"])
  assert.deepEqual(insert.rows, [
    { ID: "1", post_title: "Founder's story" },
    { ID: "2", post_title: "escaped ' quote" }
  ])
})

test("preserves Unicode, HTML, nulls, empty strings, and PHP serialization as text", () => {
  const serialized = 'a:2:{s:4:"name";s:5:"café";s:5:"emoji";s:4:"💡";}'
  const insert = parseInsert(
    `INSERT INTO \`wp_postmeta\` (\`meta_value\`, \`empty_value\`, \`null_value\`, \`html\`) VALUES ('${serialized}', '', NULL, '<p>₹ Founder &amp; startup</p>')`
  )
  assert.equal(insert.rows[0].meta_value, serialized)
  assert.equal(insert.rows[0].empty_value, "")
  assert.equal(insert.rows[0].null_value, null)
  assert.equal(insert.rows[0].html, "<p>₹ Founder &amp; startup</p>")
  assert.deepEqual(parsePhpSerialized(serialized), { name: "café", emoji: "💡" })
})

test("streaming statement boundaries handle a tiny chunk size and escaped delimiters", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "startupflash-sql-"))
  const file = path.join(directory, "fixture.sql")
  try {
    await fs.writeFile(file, "INSERT INTO `x` (`v`) VALUES ('a;\\'b'), ('₹');\nSELECT 1;", "utf8")
    const statements = []
    for await (const statement of readSqlStatements(file, { highWaterMark: 2 })) statements.push(statement)
    assert.equal(statements.length, 2)
    assert.deepEqual(parseInsert(statements[0]).rows, [{ v: "a;'b" }, { v: "₹" }])
    assert.equal(statements[1].trim(), "SELECT 1")
  } finally {
    await fs.rm(directory, { recursive: true, force: true })
  }
})

test("unsupported SQL values fail without echoing their contents", () => {
  assert.throws(() => parseMysqlValue("SECRET_TOKEN_VALUE WITH SPACES"), (error) => {
    assert.equal(error.message, "Unsupported SQL literal syntax")
    assert.equal(error.message.includes("SECRET"), false)
    return true
  })
})

