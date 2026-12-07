import { describe, expect, test } from "bun:test"
import { userMessageText } from "../src/index"

describe("userMessageText (host message shapes)", () => {
  test("extracts text from the real host shape: { id, role: 'user', content: [{ type: 'text', text }] }", () => {
    const message = {
      id: "msg_1",
      role: "user",
      content: [{ type: "text", text: "部署目标必须是 us-east-1" }],
    }
    expect(userMessageText(message)).toBe("部署目标必须是 us-east-1")
  })

  test("joins multiple text parts from the real host shape", () => {
    const message = {
      id: "msg_2",
      role: "user",
      content: [
        { type: "text", text: "第一句" },
        { type: "text", text: "第二句" },
      ],
    }
    expect(userMessageText(message)).toBe("第一句\n第二句")
  })

  test("ignores non-text parts (files, images) in content", () => {
    const message = {
      id: "msg_3",
      role: "user",
      content: [
        { type: "file", url: "x.png" },
        { type: "text", text: "看这张图，密码禁止 bcrypt" },
      ],
    }
    expect(userMessageText(message)).toBe("看这张图，密码禁止 bcrypt")
  })

  test("accepts assistant and system roles but returns undefined for them", () => {
    expect(
      userMessageText({ id: "m", role: "assistant", content: [{ type: "text", text: "reply" }] }),
    ).toBeUndefined()
    expect(userMessageText({ role: "system", content: [{ type: "text", text: "sys" }] })).toBeUndefined()
  })

  test("returns undefined for user messages with no text parts", () => {
    expect(userMessageText({ id: "m", role: "user", content: [{ type: "file", url: "a.png" }] })).toBeUndefined()
    expect(userMessageText({ id: "m", role: "user", content: [] })).toBeUndefined()
  })

  test("supports the legacy defensive shape: { type: 'user', text }", () => {
    expect(userMessageText({ type: "user", text: "旧形状消息" })).toBe("旧形状消息")
  })

  test("supports plain string content", () => {
    expect(userMessageText({ role: "user", content: "字符串内容" })).toBe("字符串内容")
  })

  test("returns undefined for garbage input", () => {
    expect(userMessageText(undefined)).toBeUndefined()
    expect(userMessageText(null)).toBeUndefined()
    expect(userMessageText("just a string")).toBeUndefined()
    expect(userMessageText(42)).toBeUndefined()
  })

  test("trims whitespace-only extraction to undefined", () => {
    expect(userMessageText({ id: "m", role: "user", content: [{ type: "text", text: "   " }] })).toBeUndefined()
  })
})
