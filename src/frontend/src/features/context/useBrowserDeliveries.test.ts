import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentDeliveryRecord } from "@/types";
import {
  consumeBrowserDeliveries,
  maybeFireBrowserNotification,
  targetsCurrentThread,
} from "./useBrowserDeliveries";
import type { DeliveryLoopContext } from "./useBrowserDeliveries";

function delivery(overrides: Partial<AgentDeliveryRecord> = {}): AgentDeliveryRecord {
  return {
    id: "d1",
    agent_handle: "agt_1111111111111111",
    host_id: "browser-1",
    host_type: "browser",
    reason: "mention",
    summary: "New delivery",
    details: null,
    action_requested: null,
    thread_id: "T1",
    message_id: null,
    thread_url: null,
    required_capabilities: [],
    intent: "fyi",
    sender_display_name: null,
    status: "pending",
    created_at: "2026-07-18T00:00:00.000Z",
    claimed_at: null,
    acknowledged_at: null,
    ...overrides,
  };
}

describe("consumeBrowserDeliveries", () => {
  test("claims, notifies, and acks in order, then stops on the next empty claim", async () => {
    const order: string[] = [];
    const item = delivery();
    let claimCount = 0;
    const ctx: DeliveryLoopContext = {
      claim: vi.fn(async () => {
        claimCount += 1;
        order.push(`claim-${claimCount}`);
        return claimCount === 1 ? item : null;
      }),
      notify: vi.fn((d) => order.push(`notify-${d.id}`)),
      ack: vi.fn(async (id) => {
        order.push(`ack-${id}`);
      }),
      release: vi.fn(async () => {
        order.push("release");
      }),
    };

    await consumeBrowserDeliveries(ctx);

    expect(order).toEqual(["claim-1", "notify-d1", "ack-d1", "claim-2"]);
    expect(ctx.release).not.toHaveBeenCalled();
  });

  test("clean stop: an immediate empty claim never notifies, acks, or releases", async () => {
    const ctx: DeliveryLoopContext = {
      claim: vi.fn(async () => null),
      notify: vi.fn(),
      ack: vi.fn(async () => {}),
      release: vi.fn(async () => {}),
    };

    await consumeBrowserDeliveries(ctx);

    expect(ctx.notify).not.toHaveBeenCalled();
    expect(ctx.ack).not.toHaveBeenCalled();
    expect(ctx.release).not.toHaveBeenCalled();
  });

  test("releases the delivery and rethrows when ack fails", async () => {
    const item = delivery();
    const ctx: DeliveryLoopContext = {
      claim: vi.fn(async () => item),
      notify: vi.fn(),
      ack: vi.fn(async () => {
        throw new Error("ack failed");
      }),
      release: vi.fn(async () => {}),
    };

    await expect(consumeBrowserDeliveries(ctx)).rejects.toThrow("ack failed");
    expect(ctx.release).toHaveBeenCalledWith("d1");
  });

  test("releases the delivery and rethrows when notify throws synchronously", async () => {
    const item = delivery();
    const ctx: DeliveryLoopContext = {
      claim: vi.fn(async () => item),
      notify: vi.fn(() => {
        throw new Error("notify failed");
      }),
      ack: vi.fn(async () => {}),
      release: vi.fn(async () => {}),
    };

    await expect(consumeBrowserDeliveries(ctx)).rejects.toThrow("notify failed");
    expect(ctx.release).toHaveBeenCalledWith("d1");
    expect(ctx.ack).not.toHaveBeenCalled();
  });
});

describe("targetsCurrentThread", () => {
  test("true when the delivery's thread matches the current thread", () => {
    expect(targetsCurrentThread(delivery({ thread_id: "T1" }), "T1")).toBe(true);
  });

  test("false when there is no current thread", () => {
    expect(targetsCurrentThread(delivery({ thread_id: "T1" }), null)).toBe(false);
  });

  test("false when the delivery has no thread_id", () => {
    expect(targetsCurrentThread(delivery({ thread_id: null }), "T1")).toBe(false);
  });
});

describe("maybeFireBrowserNotification", () => {
  const originalNotification = (globalThis as { Notification?: unknown }).Notification;

  afterEach(() => {
    (globalThis as { Notification?: unknown }).Notification = originalNotification;
  });

  test("fires a Notification tagged by delivery id when the delivery targets a different thread", () => {
    const instances: Array<{ tag?: string; onclick: (() => void) | null; close: () => void }> = [];
    class FakeNotification {
      static permission = "granted";
      tag?: string;
      onclick: (() => void) | null = null;
      constructor(
        public title: string,
        options?: { body?: string; tag?: string },
      ) {
        this.tag = options?.tag;
        instances.push(this);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    const item = delivery({ id: "d42", thread_id: "T2" });
    maybeFireBrowserNotification(item, "T1", vi.fn());

    expect(instances).toHaveLength(1);
    expect(instances[0].tag).toBe("d42");
  });

  test("does not fire when the delivery targets the current thread", () => {
    const ctor = vi.fn();
    class FakeNotification {
      static permission = "granted";
      constructor(...args: unknown[]) {
        ctor(...args);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    const item = delivery({ id: "d1", thread_id: "T1" });
    maybeFireBrowserNotification(item, "T1", vi.fn());

    expect(ctor).not.toHaveBeenCalled();
  });

  test("does not fire when permission is not granted", () => {
    const ctor = vi.fn();
    class FakeNotification {
      static permission = "denied";
      constructor(...args: unknown[]) {
        ctor(...args);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    const item = delivery({ id: "d1", thread_id: "T2" });
    maybeFireBrowserNotification(item, "T1", vi.fn());

    expect(ctor).not.toHaveBeenCalled();
  });

  test("a non-fyi intent prefixes the notification title", () => {
    const ctor = vi.fn();
    class FakeNotification {
      static permission = "granted";
      constructor(...args: unknown[]) {
        ctor(...args);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    maybeFireBrowserNotification(
      delivery({ id: "d1", intent: "question", summary: "can you look", reason: "mention" }),
      null,
      vi.fn(),
    );

    expect(ctor).toHaveBeenCalledWith("Question: can you look", expect.anything());
  });

  test("an answer intent prefixes the notification title", () => {
    const ctor = vi.fn();
    class FakeNotification {
      static permission = "granted";
      constructor(...args: unknown[]) {
        ctor(...args);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    maybeFireBrowserNotification(
      delivery({ id: "d1", intent: "answer", summary: "yes, ship it" }),
      null,
      vi.fn(),
    );

    expect(ctor).toHaveBeenCalledWith("Answer: yes, ship it", expect.anything());
  });

  test("a handoff intent prefixes the notification title", () => {
    const ctor = vi.fn();
    class FakeNotification {
      static permission = "granted";
      constructor(...args: unknown[]) {
        ctor(...args);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    maybeFireBrowserNotification(
      delivery({ id: "d1", intent: "handoff", summary: "over to you" }),
      null,
      vi.fn(),
    );

    expect(ctor).toHaveBeenCalledWith("Handoff: over to you", expect.anything());
  });

  test("an fyi intent leaves the title alone", () => {
    const ctor = vi.fn();
    class FakeNotification {
      static permission = "granted";
      constructor(...args: unknown[]) {
        ctor(...args);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    maybeFireBrowserNotification(
      delivery({ id: "d1", intent: "fyi", summary: "just a note" }),
      null,
      vi.fn(),
    );

    expect(ctor).toHaveBeenCalledWith("just a note", expect.anything());
  });

  test("a question with a sender names them in the title", () => {
    const ctor = vi.fn();
    class FakeNotification {
      static permission = "granted";
      constructor(...args: unknown[]) {
        ctor(...args);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    maybeFireBrowserNotification(
      delivery({ id: "d1", intent: "question", summary: "can you look", sender_display_name: "wren" }),
      null,
      vi.fn(),
    );

    expect(ctor).toHaveBeenCalledWith("Question from wren: can you look", expect.anything());
  });

  test("a question with no sender falls back to the bare prefix", () => {
    const ctor = vi.fn();
    class FakeNotification {
      static permission = "granted";
      constructor(...args: unknown[]) {
        ctor(...args);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    maybeFireBrowserNotification(
      delivery({ id: "d1", intent: "question", summary: "can you look", sender_display_name: null }),
      null,
      vi.fn(),
    );

    expect(ctor).toHaveBeenCalledWith("Question: can you look", expect.anything());
  });

  test("an fyi never names a sender in the title", () => {
    const ctor = vi.fn();
    class FakeNotification {
      static permission = "granted";
      constructor(...args: unknown[]) {
        ctor(...args);
      }
      close(): void {}
    }
    (globalThis as { Notification?: unknown }).Notification = FakeNotification;

    maybeFireBrowserNotification(
      delivery({ id: "d1", intent: "fyi", summary: "just a note", sender_display_name: "wren" }),
      null,
      vi.fn(),
    );

    expect(ctor).toHaveBeenCalledWith("just a note", expect.anything());
  });
});
