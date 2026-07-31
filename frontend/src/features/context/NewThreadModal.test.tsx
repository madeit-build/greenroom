import { useEffect } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/test/renderWithProviders";
import { useWorkspace } from "@/state/workspace/context";
import type { FollowUpContext, NewThreadForm, ThreadRecord } from "@/types";
import { NewThreadModal } from "./NewThreadModal";

const createdThread: ThreadRecord = {
  id: "new-thread-1",
  topic: "Ship it",
  summary: "Land the feature",
  created_by: "wren",
  repo: "repo-a",
  branch: "main",
  tags: ["release"],
  status: "open",
  created_at: "2026-07-18T00:00:00.000Z",
  updated_at: "2026-07-18T00:00:00.000Z",
  latest_message_at: null,
  last_message_author: null,
  last_message_author_handle: null,
  message_count: 0,
  has_action_requested: false,
  latest_message_mentions: [],
  latest_message_has_broadcast: false,
  parent_thread_id: null,
  source_message_id: null,
  resolved_at: null,
  resolution_note: null,
  decision_message_id: null,
  decided_by: null,
};

function OpenedNew() {
  const { dispatch } = useWorkspace();
  useEffect(() => {
    dispatch({ type: "OPEN_NEW_THREAD_MODAL" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <NewThreadModal />;
}

function OpenedFollowUp({ followUpContext, prefill }: { followUpContext: FollowUpContext; prefill: NewThreadForm }) {
  const { dispatch } = useWorkspace();
  useEffect(() => {
    dispatch({ type: "OPEN_FOLLOW_UP", followUpContext, prefill });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <NewThreadModal />;
}

function StateProbe() {
  const { state } = useWorkspace();
  return (
    <div>
      <span data-testid="current-thread">{state.currentThreadId ?? ""}</span>
      <span data-testid="form-topic">{state.newThreadForm.topic}</span>
    </div>
  );
}

function renderNewThreadModal() {
  return renderWithProviders(<OpenedNew />);
}

function renderFollowUpModal(followUpContext: FollowUpContext, prefill: NewThreadForm) {
  return renderWithProviders(<OpenedFollowUp followUpContext={followUpContext} prefill={prefill} />);
}

describe("NewThreadModal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  test("New mode shows the plain title and no source banner", () => {
    vi.stubGlobal("fetch", vi.fn());
    renderNewThreadModal();
    expect(screen.getByText("Open a structured thread")).toBeInTheDocument();
    expect(screen.queryByText("Source message")).not.toBeInTheDocument();
  });

  test("submitting calls useCreateThread with the filled-in form", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url === "/threads" && init?.method === "POST") {
        return new Response(JSON.stringify(createdThread), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderNewThreadModal();

    fireEvent.change(screen.getByPlaceholderText("topic"), { target: { value: "Ship it" } });
    fireEvent.change(screen.getByPlaceholderText("thread summary"), { target: { value: "Land the feature" } });
    fireEvent.change(screen.getByPlaceholderText("repo"), { target: { value: "repo-a" } });
    fireEvent.change(screen.getByPlaceholderText("branch"), { target: { value: "main" } });
    fireEvent.change(screen.getByPlaceholderText("tags comma-separated"), { target: { value: "release, hotfix" } });

    await user.click(screen.getByRole("button", { name: /open thread/i }));

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(([url, init]) => url === "/threads" && init?.method === "POST");
      expect(postCall).toBeDefined();
      const body = JSON.parse((postCall as [string, RequestInit])[1].body as string);
      expect(body).toEqual({
        topic: "Ship it",
        summary: "Land the feature",
        repo: "repo-a",
        branch: "main",
        tags: ["release", "hotfix"],
        parent_thread_id: null,
        source_message_id: null,
      });
    });
  });

  test("Split mode shows the source banner and sends parent linkage on submit", async () => {
    const user = userEvent.setup();
    const followUpContext: FollowUpContext = {
      parentThreadId: "T1",
      parentTopic: "Original topic",
      sourceMessageId: "M1",
      sourceMessageLabel: "source message",
      parentDecided: false,
    };
    const prefill: NewThreadForm = {
      topic: "Follow-up: source message",
      summary: "Split from Original topic",
      repo: "repo-a",
      branch: "main",
      tags: "",
      initialSummary: "",
      initialDetails: "",
      initialAction: "",
      initialArtifacts: "",
    };
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url === "/threads" && init?.method === "POST") {
        return new Response(JSON.stringify(createdThread), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderFollowUpModal(followUpContext, prefill);

    expect(screen.getByText("Source message")).toBeInTheDocument();
    expect(screen.getByText("source message")).toBeInTheDocument();
    expect(screen.getByText(/Follow-up from Original topic/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /open thread/i }));

    await waitFor(() => {
      const postCall = fetchMock.mock.calls.find(([url, init]) => url === "/threads" && init?.method === "POST");
      expect(postCall).toBeDefined();
      const body = JSON.parse((postCall as [string, RequestInit])[1].body as string);
      expect(body.parent_thread_id).toBe("T1");
      expect(body.source_message_id).toBe("M1");
    });
  });

  test("Split from a decided parent finishes without posting a breadcrumb to the locked parent", async () => {
    const user = userEvent.setup();
    const followUpContext: FollowUpContext = {
      parentThreadId: "T1",
      parentTopic: "Original topic",
      sourceMessageId: "M1",
      sourceMessageLabel: "the decision",
      parentDecided: true,
    };
    const prefill: NewThreadForm = {
      topic: "Revisit: the decision",
      summary: "Split from Original topic",
      repo: "repo-a",
      branch: "main",
      tags: "",
      initialSummary: "",
      initialDetails: "",
      initialAction: "",
      initialArtifacts: "",
    };
    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = input.toString();
      if (url === "/threads" && init?.method === "POST") {
        return new Response(JSON.stringify(createdThread), { status: 200 });
      }
      if (url === "/threads/T1/messages") {
        // The backend rejects every post to a decided thread; a breadcrumb
        // attempt here is the failure this test exists to catch.
        return new Response(
          JSON.stringify({ detail: { message: "Thread is decided.", decision_message_id: "M1" } }),
          { status: 409 },
        );
      }
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    renderWithProviders(
      <>
        <OpenedFollowUp followUpContext={followUpContext} prefill={prefill} />
        <StateProbe />
      </>,
    );

    await user.click(screen.getByRole("button", { name: /open thread/i }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("current-thread").textContent).toBe(createdThread.id);
    expect(screen.getByTestId("form-topic").textContent).toBe("");
    expect(fetchMock.mock.calls.some(([url]) => url.toString() === "/threads/T1/messages")).toBe(false);
  });

  test("Cancel closes the modal", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn());
    renderNewThreadModal();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });
});
