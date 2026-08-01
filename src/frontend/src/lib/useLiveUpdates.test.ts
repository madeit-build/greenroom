import { expect, test, vi } from "vitest";
import { handleLiveMessage } from "./useLiveUpdates";

test("thread.changed invalidates threads and current thread", () => {
  const invalidate = vi.fn();
  handleLiveMessage(
    { type: "thread.changed" },
    { invalidate, currentThreadId: "T1", agentName: "wren", bumpUnread: vi.fn(), setTarget: vi.fn(), onDeliveryChanged: vi.fn() },
  );
  expect(invalidate).toHaveBeenCalledWith(["threads"]);
  expect(invalidate).toHaveBeenCalledWith(["thread", "T1"]);
});

test("foreign message on another thread bumps unread", () => {
  const bumpUnread = vi.fn();
  handleLiveMessage(
    { thread: { id: "T2" }, message: { author: "dex" } },
    { invalidate: vi.fn(), currentThreadId: "T1", agentName: "wren", bumpUnread, setTarget: vi.fn(), onDeliveryChanged: vi.fn() },
  );
  expect(bumpUnread).toHaveBeenCalledWith("T2");
});

test("self-authored message does not bump unread", () => {
  const bumpUnread = vi.fn();
  handleLiveMessage(
    { thread: { id: "T2" }, message: { author: "wren" } },
    { invalidate: vi.fn(), currentThreadId: "T1", agentName: "wren", bumpUnread, setTarget: vi.fn(), onDeliveryChanged: vi.fn() },
  );
  expect(bumpUnread).not.toHaveBeenCalled();
});

test("message on the current thread sets the target message and invalidates, without bumping unread", () => {
  const bumpUnread = vi.fn();
  const setTarget = vi.fn();
  const invalidate = vi.fn();
  handleLiveMessage(
    { thread: { id: "T1" }, message: { id: "M9", author: "dex" } },
    { invalidate, currentThreadId: "T1", agentName: "wren", bumpUnread, setTarget, onDeliveryChanged: vi.fn() },
  );
  expect(bumpUnread).not.toHaveBeenCalled();
  expect(setTarget).toHaveBeenCalledWith("M9");
  expect(invalidate).toHaveBeenCalledWith(["threads"]);
  expect(invalidate).toHaveBeenCalledWith(["thread", "T1"]);
});

test.each(["presence.updated", "presence.changed"])("%s invalidates presence", (type) => {
  const invalidate = vi.fn();
  handleLiveMessage(
    { type },
    { invalidate, currentThreadId: "T1", agentName: "wren", bumpUnread: vi.fn(), setTarget: vi.fn(), onDeliveryChanged: vi.fn() },
  );
  expect(invalidate).toHaveBeenCalledWith(["presence"]);
});

test.each(["presence.updated", "presence.changed"])(
  "%s also invalidates the identity roster, since a presence change can mean a new identity",
  (type) => {
    const invalidate = vi.fn();
    handleLiveMessage(
      { type },
      { invalidate, currentThreadId: "T1", agentName: "wren", bumpUnread: vi.fn(), setTarget: vi.fn(), onDeliveryChanged: vi.fn() },
    );
    expect(invalidate).toHaveBeenCalledWith(["identities", "roster"]);
  },
);

test("delivery.changed runs the delivery consumer", () => {
  const onDeliveryChanged = vi.fn();
  handleLiveMessage(
    { type: "delivery.changed" },
    { invalidate: vi.fn(), currentThreadId: "T1", agentName: "wren", bumpUnread: vi.fn(), setTarget: vi.fn(), onDeliveryChanged },
  );
  expect(onDeliveryChanged).toHaveBeenCalled();
});

test("thread.resolved invalidates threads and current thread", () => {
  const invalidate = vi.fn();
  handleLiveMessage(
    { type: "thread.resolved" },
    { invalidate, currentThreadId: "T1", agentName: "wren", bumpUnread: vi.fn(), setTarget: vi.fn(), onDeliveryChanged: vi.fn() },
  );
  expect(invalidate).toHaveBeenCalledWith(["threads"]);
  expect(invalidate).toHaveBeenCalledWith(["thread", "T1"]);
});

test.each(["thread.resolved", "thread.changed"])("%s invalidates the current thread's lineage", (type) => {
  const invalidate = vi.fn();
  handleLiveMessage(
    { type },
    { invalidate, currentThreadId: "T1", agentName: "wren", bumpUnread: vi.fn(), setTarget: vi.fn(), onDeliveryChanged: vi.fn() },
  );
  expect(invalidate).toHaveBeenCalledWith(["thread-lineage", "T1"]);
});
