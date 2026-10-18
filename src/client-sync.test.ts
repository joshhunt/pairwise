import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { createCompetition, readCompetitions } from "./storage";
import {
  connectSync,
  disconnectSync,
  subscribeSync,
  syncNow,
  type SyncStatus,
} from "./client-sync";
import { loadSyncCredentials } from "./sync-settings";
import type { SyncDocument, SyncPushRow } from "./sync-protocol";
import type { Competition } from "./types";

it("rejects an invalid secret without storing it, syncs rankings, and preserves local data on disconnect", async () => {
  vi.stubGlobal("window", {
    setInterval: globalThis.setInterval.bind(globalThis),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("location", { origin: "http://127.0.0.1:5173" });
  vi.stubGlobal("BroadcastChannel", undefined);
  const stored = new Map<string, SyncDocument>();
  let sequence = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const request = new Request(
        new URL(String(input), "http://127.0.0.1:5173"),
        options,
      );
      if (request.headers.get("authorization") !== "Bearer correct")
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      if (request.url.endsWith("/identity"))
        return Response.json({ workspaceId: "private-workspace" });
      if (request.headers.get("x-pairwise-workspace") !== "private-workspace")
        return Response.json({ error: "Workspace changed" }, { status: 409 });
      if (request.url.includes("/pull"))
        return Response.json({
          documents:
            sequence > Number(new URL(request.url).searchParams.get("after"))
              ? [...stored.values()]
              : [],
          checkpoint: {
            sequence,
            token: sequence ? `sequence-${sequence}` : "",
          },
        });
      if (request.url.endsWith("/push")) {
        const rows = (await request.json()) as SyncPushRow[];
        for (const row of rows) {
          stored.set(row.newDocumentState.id, row.newDocumentState);
          sequence++;
        }
        return Response.json([]);
      }
      return Response.json({}, { status: 404 });
    }),
  );
  const states: SyncStatus[] = [];
  const unsubscribe = subscribeSync((status) => states.push(status));
  try {
    await expect(connectSync("incorrect")).rejects.toThrow();
    expect(await loadSyncCredentials()).toBeUndefined();
    await connectSync("correct");
    const competition: Competition = {
      id: "sync-integration",
      name: "Watchlist",
      question: "Which film?",
      algorithm: "merge-sort-checks-v1",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      initialOrder: ["a", "b"],
      films: [
        { id: "a", title: "A" },
        { id: "b", title: "B" },
      ],
      comparisons: [],
    };
    await createCompetition(competition);
    await syncNow();
    expect(
      [...stored.values()].map((row) => JSON.parse(row.payload)),
    ).toContainEqual(competition);
    expect(states.at(-1)?.phase).toBe("synced");
    await disconnectSync();
    expect(await loadSyncCredentials()).toBeUndefined();
    expect(
      (await readCompetitions()).some(
        (row) => row.competition.id === competition.id,
      ),
    ).toBe(true);
  } finally {
    unsubscribe();
    await disconnectSync();
    vi.unstubAllGlobals();
  }
});
