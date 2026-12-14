import "fake-indexeddb/auto";
import { expect, it, vi } from "vitest";
import { openDB } from "idb";
import { createCompetition, readCompetitions } from "./storage";
import {
  connectSync,
  disconnectSync,
  subscribeSync,
  syncNow,
  type SyncStatus,
} from "./client-sync";
import { loadSyncConnection } from "./sync-settings";
import type { SyncDocument, SyncPushRow } from "./sync-protocol";
import type { Competition } from "./types";

it("migrates a connected browser without its old secret, syncs rankings, and preserves local data on disconnect", async () => {
  vi.stubGlobal("window", {
    setInterval: globalThis.setInterval.bind(globalThis),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("location", { origin: "http://127.0.0.1:5173" });
  vi.stubGlobal("BroadcastChannel", undefined);
  const stored = new Map<string, SyncDocument>();
  const settings = await openDB("pairwise-device-settings", 1, {
    upgrade(db) {
      db.createObjectStore("settings");
    },
  });
  await settings.put(
    "settings",
    { workspaceId: "private-workspace", secret: "obsolete-secret" },
    "sync",
  );
  settings.close();
  let sequence = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      const request = new Request(
        new URL(String(input), "http://127.0.0.1:5173"),
        options,
      );
      expect(request.headers.has("authorization")).toBe(false);
      if (request.url.endsWith("/identity")) {
        expect(request.headers.has("x-pairwise-workspace")).toBe(false);
        return Response.json({ workspaceId: "private-workspace" });
      }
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
    await vi.waitFor(() =>
      expect(states.some((state) => state.connected)).toBe(true),
    );
    expect(await loadSyncConnection()).toEqual({
      workspaceId: "private-workspace",
    });
    const migrated = await openDB("pairwise-device-settings", 1);
    expect(await migrated.get("settings", "sync")).toEqual({
      workspaceId: "private-workspace",
    });
    migrated.close();
    await connectSync();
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
    expect(await loadSyncConnection()).toBeUndefined();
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
