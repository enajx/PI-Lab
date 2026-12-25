import { describe, expect, test } from "vitest"
import { readHookEvent } from "./hookEvents"

describe("usage limits", () => {
  test("Claude's StopFailure distinguishes rate limits from overloaded servers and other errors", () => {
    const hook = { hook_event_name: "StopFailure", last_assistant_message: "Rate limit reached" }
    expect(readHookEvent("claude-code", { ...hook, error: "rate_limit" })).toMatchObject({
      usageLimit: true,
      state: { state: "done" },
    })
    for (const error of ["server_error", "max_output_tokens", "billing_error", undefined]) {
      expect(readHookEvent("claude-code", { ...hook, error }).usageLimit).toBe(false)
    }
    expect(
      readHookEvent("claude-code", { ...hook, error: "rate_limit", agent_id: "child" }).usageLimit,
    ).toBe(false)
    expect(
      readHookEvent("claude-code", { ...hook, hook_event_name: "Stop", error: "rate_limit" })
        .usageLimit,
    ).toBe(false)
  })

  const codex = {
    hook_event_name: "PostModelRequest",
    kind: "sampling",
    status: "failed",
    session_id: "main",
    thread_id: "main",
    error: "You’ve hit your usage limit. Upgrade to Pro or try again later.",
  }
  test("Codex reports a terminal usage error without a separate Stop", () => {
    for (const error of [
      codex.error,
      "You've hit your usage limit for this model. Switch to another model now.",
      "Quota exceeded. Check your plan and billing details.",
      "Your API organization has reached its spend limit.",
      "You hit your spend cap set by the owner of your workspace.",
      "Your workspace is out of credits. Add credits to continue.",
    ]) {
      expect(readHookEvent("codex", { ...codex, error })).toMatchObject({
        usageLimit: true,
        state: { state: "done" },
      })
    }
  })
  test("Codex requests that may retry, background requests and cancellations do not end the turn", () => {
    for (const change of [
      { status: "completed" },
      { status: "cancelled" },
      { kind: "background_compaction" },
      { thread_id: "child" },
      { agent_id: "child" },
      { error: "rate limit exceeded: slow down" },
      { error: "exceeded retry limit, last status: 429 Too Many Requests" },
      { error: "unexpected status 503 Service Unavailable" },
      { error: undefined },
    ]) {
      expect(readHookEvent("codex", { ...codex, ...change })).toMatchObject({
        usageLimit: false,
        state: null,
      })
    }
  })

  test("agy needs a final quota error in the main conversation", () => {
    const hook = {
      hookEventName: "Stop",
      terminationReason: "ERROR",
      fullyIdle: true,
      conversationId: "main",
      rootConversationId: "main",
      error: "RESOURCE_EXHAUSTED: You have exhausted your quota for this model.",
    }
    for (const error of [
      hook.error,
      "Usage limit reached.",
      "You exceeded your current quota, please check your plan and billing details.",
    ]) {
      expect(readHookEvent("gemini", { ...hook, error }).usageLimit).toBe(true)
    }
    for (const change of [
      { terminationReason: "MAX_TOKEN_BUDGET_EXCEEDED" },
      { terminationReason: "USER_CANCELED" },
      { fullyIdle: false },
      { conversationId: "child" },
      { error: "Server overloaded" },
      { error: "RESOURCE_EXHAUSTED" },
      { error: "Failed to check quota" },
      { error: undefined },
    ]) {
      expect(readHookEvent("gemini", { ...hook, ...change }).usageLimit).toBe(false)
    }
  })
})

test("a plain text question in the last assistant message needs an answer", () => {
  const stop = { hook_event_name: "Stop", last_assistant_message: "Is the plot ready?" }
  expect(
    readHookEvent("codex", { ...stop, last_assistant_message: "> NEED FROM YOU: select a file." })
      .state,
  ).toEqual({ state: "done", asksQuestion: true })
  expect(readHookEvent("claude-code", stop).state).toEqual({ state: "done", asksQuestion: true })
  expect(
    readHookEvent("codex", { ...stop, last_assistant_message: "Is the plot ready? Yes." }).state,
  ).toEqual({ state: "done" })
})
