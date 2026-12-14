/**
 * 摘要丢失审计：量化"没有 Compaction Guard，用户哪些话会在压缩后永久丢失"。
 *
 * 方法：对每个被捕获的会话，逐条检查 entry.text 是否仍存在于
 * "最后一次压缩后的模型可见上下文"（summary + 其后全部消息，含 keepID 保留消息）。
 * 不在 = 无插件即丢失 = 插件救回的直接证据。
 *
 * 用法：bun scripts/audit-gone.ts [db路径，默认 ~/.local/share/opencode/opencode.db]
 * 局限：data 字段是 JSON 转义文本，含引号/换行的条目可能误判为丢失（方向：高估救回数）。
 */
import { Database } from "bun:sqlite"
import { looksLikeHostInjected } from "../src/retention"

const dbPath = process.argv[2] ?? `${process.env.HOME}/.local/share/opencode/opencode.db`
const db = new Database(dbPath, { readonly: true })
const rows = db.query("select key, value from kv where key like '%compaction-guard/ses_%'").all() as any[]

let totalEntries = 0
let totalGone = 0
let totalNoise = 0
const lines: string[] = []

for (const row of rows) {
  const sid = row.key.slice(row.key.indexOf("ses_"))
  const rec = JSON.parse(row.value)
  const entries: { text: string }[] = rec.entries ?? []
  if (entries.length === 0) continue

  const comp = db
    .query("select seq, data from session_message where session_id=? and type='compaction' order by seq desc limit 1")
    .get(sid) as any

  let contextText = ""
  if (comp) {
    contextText += comp.data
    const posts = db
      .query("select data from session_message where session_id=? and seq>? order by seq")
      .all(sid, comp.seq) as any[]
    contextText += posts.map(p => p.data).join("\n")
  } else {
    const all = db.query("select data from session_message where session_id=? order by seq").all(sid) as any[]
    contextText = all.map(p => p.data).join("\n")
  }

  const gone = entries.filter(e => typeof e.text === "string" && !contextText.includes(e.text))
  const goneNoise = gone.filter(e => looksLikeHostInjected(e.text))
  const goneReal = gone.filter(e => !looksLikeHostInjected(e.text))
  totalEntries += entries.length
  totalGone += gone.length
  totalNoise += goneNoise.length

  lines.push(`${sid.slice(0, 14)}… entries=${entries.length} 压缩后已丢=${gone.length}（噪音=${goneNoise.length} 真实=${goneReal.length}）`)
  for (const g of goneReal.slice(0, 3)) lines.push(`    丢失: ${g.text.slice(0, 55)}`)
}

console.log(lines.join("\n"))
console.log(`\n=== 总计: 捕获 ${totalEntries} 条 / 压缩后丢失 ${totalGone} 条（其中噪音 ${totalNoise}，真实 ${totalGone - totalNoise}）===`)
