import "fake-indexeddb/auto";
import { afterEach, expect, it, vi } from "vitest";
import { createCompetition, readCompetitions } from "./storage";
import {
  connectSync,
  disconnectSync,
  subscribeSync,
  syncNow,
  type SyncStatus,
} from "./client-sync";
import { loadSyncConnection } from "./sync-settings";
import {
  competitionRecord,
  type SyncDocument,
  type SyncPushRow,
} from "./sync-protocol";
import { createId } from "./id";
import type { Competition } from "./types";

function fixture(id: string): Competition {
  return {
    id,
    name: id,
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
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function setupBrowser(fetcher: (request: Request) => Promise<Response>) {
  let poll: (() => void) | undefined;
  vi.stubGlobal("window", {
    setInterval(callback: () => void) {
      poll = callback;
      // The test invokes the registered five-second poll directly so it
      // observes the production callback without waiting on wall-clock time.
      return globalThis.setInterval(() => {}, 60_000);
    },
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("location", { origin: "http://127.0.0.1:5173" });
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL, options?: RequestInit) =>
      fetcher(
        new Request(new URL(String(input), "http://127.0.0.1:5173"), options),
      ),
    ),
  );
  return {
    poll: () => {
      if (!poll) throw new Error("Replication polling has not started.");
      poll();
    },
  };
}

afterEach(async () => {
  await disconnectSync();
  vi.unstubAllGlobals();
});

it("keeps disconnect authoritative when a previous manual sync identity request finishes later", async () => {
  const heldIdentity = deferred<Response>();
  let holdIdentity = false;
  let heldIdentityRequested = false;
  const uploaded = new Map<string, SyncDocument>();
  setupBrowser(async (request) => {
    if (request.url.endsWith("/identity")) {
      if (holdIdentity) {
        heldIdentityRequested = true;
        return heldIdentity.promise;
      }
      return Response.json({ workspaceId: "race-workspace" });
    }
    if (request.url.includes("/pull"))
      return Response.json({
        documents: [],
        checkpoint: { sequence: 0, token: "" },
      });
    if (request.url.endsWith("/push")) {
      for (const row of (await request.json()) as SyncPushRow[])
        uploaded.set(row.newDocumentState.id, row.newDocumentState);
      return Response.json([]);
    }
    return Response.json({}, { status: 404 });
  });
  const states: SyncStatus[] = [];
  const unsubscribe = subscribeSync((status) => states.push(status));
  try {
    await connectSync();
    await syncNow();
    holdIdentity = true;
    const pending = syncNow();
    await vi.waitFor(() => expect(heldIdentityRequested).toBe(true));
    await disconnectSync();
    heldIdentity.resolve(Response.json({ workspaceId: "race-workspace" }));
    await pending;
    const local = fixture("disconnect-while-identity-pending");
    await createCompetition(local);
    expect(states.at(-1)?.phase).toBe("local");
    expect(await loadSyncConnection()).toBeUndefined();
    expect(
      (await readCompetitions()).some((row) => row.competition.id === local.id),
    ).toBe(true);
    expect(
      [...uploaded.values()].some(
        (row) => JSON.parse(row.payload).id === local.id,
      ),
    ).toBe(false);
  } finally {
    unsubscribe();
  }
});

it("ignores an old request failure after reconnecting and continues polling remote changes", async () => {
  const oldPull = deferred<Response>();
  let holdOldPull = false;
  let pendingOldPull = false;
  let secondPullObserved = false;
  let connectionGeneration = 0;
  let temporarilyUnavailable = false;
  let sequence = 0;
  const remote = new Map<
    string,
    { document: SyncDocument; sequence: number }
  >();
  const browser = setupBrowser(async (request) => {
    expect(request.headers.has("authorization")).toBe(false);
    if (request.url.endsWith("/identity"))
      return Response.json({ workspaceId: "same-workspace" });
    if (request.url.includes("/pull")) {
      if (connectionGeneration === 0 && holdOldPull) {
        holdOldPull = false;
        pendingOldPull = true;
        return oldPull.promise;
      }
      if (connectionGeneration === 1) secondPullObserved = true;
      if (connectionGeneration === 1 && temporarilyUnavailable)
        return Response.json({ error: "proxy restarting" }, { status: 503 });
      const after = Number(new URL(request.url).searchParams.get("after"));
      const changes = [...remote.values()].filter(
        (row) => row.sequence > after,
      );
      return Response.json({
        documents: changes.map((row) => row.document),
        checkpoint: {
          sequence: changes.at(-1)?.sequence ?? after,
          token: sequence ? `s-${sequence}` : "",
        },
      });
    }
    if (request.url.endsWith("/push")) {
      for (const row of (await request.json()) as SyncPushRow[]) {
        sequence++;
        remote.set(row.newDocumentState.id, {
          document: row.newDocumentState,
          sequence,
        });
      }
      return Response.json([]);
    }
    return Response.json({}, { status: 404 });
  });
  const statuses: SyncStatus[] = [];
  const unsubscribe = subscribeSync((status) => statuses.push(status));
  try {
    await connectSync();
    await syncNow();
    holdOldPull = true;
    const pendingSync = syncNow();
    await vi.waitFor(() => expect(pendingOldPull).toBe(true), {
      timeout: 2000,
    });
    await disconnectSync();
    connectionGeneration++;
    const replacement = connectSync();
    await vi.waitFor(() => expect(secondPullObserved).toBe(true), {
      timeout: 2000,
    });
    oldPull.resolve(Response.json({ error: "old workspace" }, { status: 409 }));
    await replacement;
    await pendingSync;
    await syncNow();
    const incoming = fixture("arrives-after-replacement");
    sequence++;
    const document = {
      ...competitionRecord(incoming, createId()),
      _deleted: false,
    };
    remote.set(document.id, { document, sequence });
    temporarilyUnavailable = true;
    browser.poll();
    await vi.waitFor(() => expect(statuses.at(-1)?.phase).toBe("offline"), {
      timeout: 2000,
    });
    temporarilyUnavailable = false;
    await vi.waitFor(
      async () => {
        expect(
          (await readCompetitions()).some(
            (row) => row.competition.id === incoming.id,
          ),
        ).toBe(true);
        // RxDB's actual retryTime is 5s; this verifies that a proxy 503 did
        // not pause replication and the queued remote edit arrives on retry.
      },
      { timeout: 7000, interval: 50 },
    );
    expect(statuses.at(-1)?.phase).not.toBe("error");
  } finally {
    unsubscribe();
  }
}, 15_000);
