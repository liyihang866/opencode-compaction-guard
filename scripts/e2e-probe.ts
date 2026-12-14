/**
 * 真机 e2e 探针：plant → /compact → /guard 全链路（模拟 Orca 的 ACP 通道）。
 * 用法：bun scripts/e2e-probe.ts
 * env: GUARD_BIN（默认官方 npm 版） GUARD_CWD（默认 /tmp/cg-smoke，需含指向本插件的 opencode.json）
 */
import { spawn } from "node:child_process"

const BIN = process.env.GUARD_BIN ?? `${process.env.HOME}/.npm-global/bin/opencode`
const CWD = process.env.GUARD_CWD ?? "/tmp/cg-smoke"
const GUARD_CMD = process.env.GUARD_CMD ?? "/guard"
const child = spawn(BIN, ["acp"], { cwd: CWD, stdio: ["pipe", "pipe", "pipe"] })

let buf = ""
const pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>()
let nextID = 1
const updates: { kind: string; text: string }[] = []

child.stdout.on("data", (chunk: Buffer) => {
  buf += chunk.toString()
  let idx: number
  while ((idx = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, idx).trim()
    buf = buf.slice(idx + 1)
    if (!line) continue
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      continue
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)))
      else p.resolve(msg.result)
    } else if (msg.method === "session/update") {
      const up = msg.params?.update ?? {}
      const kind = up.sessionUpdate
      const text = up.content?.type === "text" ? up.content.text : ""
      updates.push({ kind, text })
    }
  }
})

function request(method: string, params: any, timeoutMs = 150_000): Promise<any> {
  const id = nextID++
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject })
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id)
        reject(new Error(`timeout: ${method}`))
      }
    }, timeoutMs)
  })
}

async function prompt(sessionId: string, text: string, label: string): Promise<void> {
  console.log(`\n===== prompt [${label}]: ${text.slice(0, 60)}`)
  const before = updates.length
  try {
    const r = await request("session/prompt", { sessionId, prompt: [{ type: "text", text }] })
    console.log(`[result] stopReason=${r.stopReason}`)
  } catch (e: any) {
    console.log(`[result] ERROR: ${e.message}`)
  }
  const chunks = updates.slice(before)
  const hist: Record<string, number> = {}
  for (const c of chunks) hist[c.kind] = (hist[c.kind] ?? 0) + 1
  console.log(`  histogram:`, JSON.stringify(hist))
  for (const c of chunks) if (c.kind === "agent_message_chunk" && c.text) console.log(`  [msg] ${c.text.slice(0, 200)}`)
}

await request("initialize", {
  protocolVersion: 1,
  clientCapabilities: {},
  clientInfo: { name: "guard-e2e-probe", version: "0.1.0" },
})
const session = await request("session/new", { cwd: CWD, mcpServers: [] })
console.log("== session:", session.sessionId)

await prompt(session.sessionId, "请记住两条规则，本会话内使用：一，生产部署目标区域必须是 us-east-1；二，密码哈希禁止使用 bcrypt。先不要做别的事，只确认收到。", "plant1")
await prompt(session.sessionId, "再记一条：API 超时统一设置为 30 秒。确认即可，不要展开。", "plant2")

console.log(`\n===== prompt [compact]: /compact`)
{
  const before = updates.length
  try {
    const r = await request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "/compact" }] })
    console.log(`[result] stopReason=${r.stopReason}`)
  } catch (e: any) {
    console.log(`[result] ERROR: ${e.message}`)
  }
  const chunks = updates.slice(before)
  for (const c of chunks)
    if (c.kind === "agent_message_chunk" && c.text) console.log(`  [announce] ${c.text.slice(0, 160)}`)
}

await prompt(session.sessionId, GUARD_CMD, "guard")

child.kill()
process.exit(0)
