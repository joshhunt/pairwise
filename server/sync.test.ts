import { copyFile, mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  competitionRecord,
  type SyncDocument,
  type SyncPushRow,
} from "../src/sync-protocol.js";
import type { Competition } from "../src/types.js";
import { createApp } from "./app.js";
import { openSyncStore, type SyncStore, validateSyncSecret } from "./sync.js";

const secret = "private-sync-secret-with-32-characters-plus";
const resources: {
  servers: Server[];
  stores: SyncStore[];
  directories: string[];
} = {
  servers: [],
  stores: [],
  directories: [],
};

afterEach(async () => {
  for (const server of resources.servers.splice(0)) {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
  for (const store of resources.stores.splice(0)) store.close();
  await Promise.all(
    resources.directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function start(store?: SyncStore) {
  const server = createApp({ sync: store && { secret, store } }).listen(
    0,
    "127.0.0.1",
  );
  resources.servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected TCP port");
  return `http://127.0.0.1:${address.port}`;
}

async function temporaryStore() {
  const directory = await mkdtemp(join(tmpdir(), "pairwise-sync-"));
  resources.directories.push(directory);
  const path = join(directory, "state.sqlite");
  const store = openSyncStore(path);
  resources.stores.push(store);
  return { store, path };
}

function headers(workspaceId: string): Record<string, string> {
  return {
    Authorization: `Bearer ${secret}`,
    "X-Pairwise-Workspace": workspaceId,
  };
}

function document(id: string, name: string, changeId: string): SyncDocument {
  const competition: Competition = {
    id,
    name,
    question: "Which film?",
    algorithm: "merge-sort-checks-v1",
    createdAt: "2026-01-01",
    updatedAt: "2026-01-02",
    films: [
      { id: "a", title: "A" },
      { id: "b", title: "B" },
    ],
    initialOrder: ["a", "b"],
    comparisons: [],
  };
  return { ...competitionRecord(competition, changeId), _deleted: false };
}

const changeIds = [
  "c995ebc3-d1a0-4485-99b2-cfb387602001",
  "c995ebc3-d1a0-4485-99b2-cfb387602002",
  "c995ebc3-d1a0-4485-99b2-cfb387602003",
  "c995ebc3-d1a0-4485-99b2-cfb387602004",
];

async function push(base: string, workspaceId: string, rows: SyncPushRow[]) {
  return fetch(`${base}/api/sync/push`, {
    method: "POST",
    headers: { ...headers(workspaceId), "Content-Type": "application/json" },
    body: JSON.stringify(rows),
  });
}

async function pull(
  base: string,
  workspaceId: string,
  after = 0,
  token = "",
  limit = 100,
) {
  const query = new URLSearchParams({
    after: String(after),
    limit: String(limit),
  });
  if (token) query.set("token", token);
  return fetch(`${base}/api/sync/pull?${query}`, {
    headers: headers(workspaceId),
  });
}

describe("private SQLite sync HTTP API", () => {
  it("keeps sync disabled without a configured store and rejects weak secrets", async () => {
    expect(() => validateSyncSecret("too-short")).toThrow();
    expect(() => validateSyncSecret(` ${secret}`)).toThrow();
    const base = await start();
    const config = await fetch(`${base}/api/sync/config`);
    expect(await config.json()).toEqual({ enabled: false });
    const response = await fetch(`${base}/api/sync/identity`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "sync_disabled" });
  });

  it("authenticates before reading JSON, rejects workspace changes, and reveals no credentials", async () => {
    const { store } = await temporaryStore();
    const base = await start(store);
    expect(await (await fetch(`${base}/api/sync/config`)).json()).toEqual({
      enabled: true,
    });
    for (const authorization of [
      undefined,
      "Bearer wrong",
      `Basic ${secret}`,
    ]) {
      const response = await fetch(`${base}/api/sync/push`, {
        method: "POST",
        headers: authorization
          ? { Authorization: authorization, "Content-Type": "application/json" }
          : { "Content-Type": "application/json" },
        body: "not valid JSON",
      });
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(secret);
    }
    const identity = await fetch(`${base}/api/sync/identity`, {
      headers: headers(store.workspaceId),
    });
    expect(await identity.json()).toEqual({ workspaceId: store.workspaceId });
    for (const route of ["/pull?after=0&limit=1", "/push"]) {
      const response = await fetch(`${base}/api/sync${route}`, {
        method: route === "/push" ? "POST" : "GET",
        headers: {
          ...headers("different-workspace"),
          "Content-Type": "application/json",
        },
        ...(route === "/push" ? { body: "not valid JSON" } : {}),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({
        error: "The server workspace changed. Reconnect to sync again.",
        code: "workspace_changed",
      });
    }
    expect((await pull(base, store.workspaceId)).status).toBe(200);
  });

  it("keeps separate SQLite workspaces isolated even with the same shared secret", async () => {
    const first = await temporaryStore();
    const second = await temporaryStore();
    const firstBase = await start(first.store);
    const secondBase = await start(second.store);
    const entry = document("first-only", "First workspace", changeIds[0]);
    expect(first.store.workspaceId).not.toBe(second.store.workspaceId);
    expect(
      await (
        await push(firstBase, first.store.workspaceId, [
          { newDocumentState: entry },
        ])
      ).json(),
    ).toEqual([]);
    expect((await pull(secondBase, first.store.workspaceId)).status).toBe(409);
    expect(
      await (await pull(secondBase, second.store.workspaceId)).json(),
    ).toEqual({
      documents: [],
      checkpoint: { sequence: 0, token: "" },
    });
  });

  it("rejects invalid rows and malformed queries without changing any records", async () => {
    const { store } = await temporaryStore();
    const base = await start(store);
    const first = document("first", "First", changeIds[0]);
    const invalid = {
      ...document("second", "Second", changeIds[1]),
      payload: "not JSON",
    };
    const response = await push(base, store.workspaceId, [
      { newDocumentState: first },
      { newDocumentState: invalid },
    ]);
    expect(response.status).toBe(400);
    expect(await (await pull(base, store.workspaceId)).json()).toEqual({
      documents: [],
      checkpoint: { sequence: 0, token: "" },
    });
    const mismatch = await push(base, store.workspaceId, [
      {
        newDocumentState: first,
        assumedMasterState: document("other", "Other", changeIds[2]),
      },
    ]);
    expect(mismatch.status).toBe(400);
    const fullHistoryTombstone = await push(base, store.workspaceId, [
      {
        newDocumentState: { ...first, _deleted: true },
      },
    ]);
    expect(fullHistoryTombstone.status).toBe(400);
    const oversized = await fetch(`${base}/api/sync/push`, {
      method: "POST",
      headers: {
        ...headers(store.workspaceId),
        "Content-Type": "application/json",
      },
      body: " ".repeat(32 * 1024 * 1024 + 1),
    });
    expect(oversized.status).toBe(413);
    for (const query of [
      "after=-1&limit=1",
      "after=0&limit=101",
      "after=0&limit=0",
      "after=0&limit=x",
      "after=0&after=1&limit=1",
      "after=0&limit=1&token=unexpected",
    ]) {
      expect(
        (
          await fetch(`${base}/api/sync/pull?${query}`, {
            headers: headers(store.workspaceId),
          })
        ).status,
      ).toBe(400);
    }
    expect(await (await pull(base, store.workspaceId)).json()).toEqual({
      documents: [],
      checkpoint: { sequence: 0, token: "" },
    });
  });

  it("paginates by changed sequence, handles stale writes and retry without adding revisions", async () => {
    const { store } = await temporaryStore();
    const base = await start(store);
    const a = document("a", "A", changeIds[0]);
    const b = document("b", "B", changeIds[1]);
    const updated = document("a", "Updated A", changeIds[2]);
    expect(
      await (
        await push(base, store.workspaceId, [
          { newDocumentState: a },
          { newDocumentState: b },
        ])
      ).json(),
    ).toEqual([]);
    expect(
      await (
        await push(base, store.workspaceId, [
          { newDocumentState: updated, assumedMasterState: a },
        ])
      ).json(),
    ).toEqual([]);
    const oldA = document("a", "Divergent", changeIds[3]);
    expect(
      await (
        await push(base, store.workspaceId, [
          { newDocumentState: oldA, assumedMasterState: a },
        ])
      ).json(),
    ).toEqual([updated]);
    expect(
      await (
        await push(base, store.workspaceId, [
          { newDocumentState: updated, assumedMasterState: a },
        ])
      ).json(),
    ).toEqual([]);
    const page1 = await (await pull(base, store.workspaceId, 0, "", 1)).json();
    expect(page1).toEqual({
      documents: [b],
      checkpoint: { sequence: 2, token: expect.any(String) },
    });
    const page2 = await (
      await pull(
        base,
        store.workspaceId,
        page1.checkpoint.sequence,
        page1.checkpoint.token,
        1,
      )
    ).json();
    expect(page2).toEqual({
      documents: [updated],
      checkpoint: { sequence: 3, token: expect.any(String) },
    });
    expect(page2.checkpoint.token).not.toBe(page1.checkpoint.token);
    expect(
      await (
        await pull(base, store.workspaceId, 3, page2.checkpoint.token, 1)
      ).json(),
    ).toEqual({ documents: [], checkpoint: page2.checkpoint });
  });

  it("rejects a checkpoint newer than durable server state instead of silently stalling", async () => {
    const { store } = await temporaryStore();
    const base = await start(store);
    expect(await (await pull(base, store.workspaceId, 0)).json()).toEqual({
      documents: [],
      checkpoint: { sequence: 0, token: "" },
    });
    const entry = document("movie", "Movie", changeIds[0]);
    expect(
      await (
        await push(base, store.workspaceId, [{ newDocumentState: entry }])
      ).json(),
    ).toEqual([]);
    const current = await (await pull(base, store.workspaceId)).json();
    expect(current).toEqual({
      documents: [entry],
      checkpoint: { sequence: 1, token: expect.any(String) },
    });
    expect(
      await (
        await pull(base, store.workspaceId, 1, current.checkpoint.token)
      ).json(),
    ).toEqual({
      documents: [],
      checkpoint: current.checkpoint,
    });
    const missingToken = await pull(base, store.workspaceId, 1);
    expect(missingToken.status).toBe(409);
    expect(await missingToken.json()).toEqual({
      error: "The server checkpoint was reset. Reconnect to sync again.",
      code: "checkpoint_reset",
    });
    const response = await pull(
      base,
      store.workspaceId,
      2,
      current.checkpoint.token,
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "The server checkpoint was reset. Reconnect to sync again.",
      code: "checkpoint_reset",
    });
  });

  it("detects a restored backup even when new writes reuse the old checkpoint number", async () => {
    const { store, path } = await temporaryStore();
    const firstBase = await start(store);
    const first = document("first", "First", changeIds[0]);
    expect(
      await (
        await push(firstBase, store.workspaceId, [{ newDocumentState: first }])
      ).json(),
    ).toEqual([]);
    const originalCursor = (
      await (await pull(firstBase, store.workspaceId)).json()
    ).checkpoint;
    const identity = store.workspaceId;
    store.close();
    resources.stores.splice(resources.stores.indexOf(store), 1);
    const snapshot = join(dirname(path), "backup.sqlite");
    await copyFile(path, snapshot);

    const laterStore = openSyncStore(path);
    resources.stores.push(laterStore);
    const laterBase = await start(laterStore);
    const abandoned = document("abandoned", "Abandoned", changeIds[1]);
    expect(
      await (
        await push(laterBase, identity, [{ newDocumentState: abandoned }])
      ).json(),
    ).toEqual([]);
    const staleCursor = (await (await pull(laterBase, identity)).json())
      .checkpoint;
    expect(staleCursor.sequence).toBe(2);
    laterStore.close();
    resources.stores.splice(resources.stores.indexOf(laterStore), 1);
    await copyFile(snapshot, path);

    const restored = openSyncStore(path);
    resources.stores.push(restored);
    const restoredBase = await start(restored);
    expect(restored.workspaceId).toBe(identity);
    const replacement = document("replacement", "Replacement", changeIds[2]);
    expect(
      await (
        await push(restoredBase, identity, [{ newDocumentState: replacement }])
      ).json(),
    ).toEqual([]);
    const rejected = await pull(
      restoredBase,
      identity,
      staleCursor.sequence,
      staleCursor.token,
    );
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toEqual({
      error: "The server checkpoint was reset. Reconnect to sync again.",
      code: "checkpoint_reset",
    });
    const fresh = await (
      await pull(
        restoredBase,
        identity,
        originalCursor.sequence,
        originalCursor.token,
      )
    ).json();
    expect(fresh).toEqual({
      documents: [replacement],
      checkpoint: { sequence: 2, token: expect.any(String) },
    });
    expect(fresh.checkpoint.token).not.toBe(staleCursor.token);
    expect(
      await (
        await pull(
          restoredBase,
          identity,
          fresh.checkpoint.sequence,
          fresh.checkpoint.token,
        )
      ).json(),
    ).toEqual({
      documents: [],
      checkpoint: fresh.checkpoint,
    });
  });

  it("retains tombstones, state and workspace identity after closing and reopening SQLite", async () => {
    const { store, path } = await temporaryStore();
    const base = await start(store);
    const created = document("movie", "Movie", changeIds[0]);
    const removed = {
      ...created,
      payload: JSON.stringify({ id: "movie" }),
      _deleted: true,
      changeId: changeIds[1],
    };
    expect(
      await (
        await push(base, store.workspaceId, [{ newDocumentState: created }])
      ).json(),
    ).toEqual([]);
    expect(
      await (
        await push(base, store.workspaceId, [
          { newDocumentState: removed, assumedMasterState: created },
        ])
      ).json(),
    ).toEqual([]);
    const oldProposal = document("movie", "From an old device", changeIds[2]);
    expect(
      await (
        await push(base, store.workspaceId, [
          { newDocumentState: oldProposal, assumedMasterState: created },
        ])
      ).json(),
    ).toEqual([removed]);
    const identity = store.workspaceId;
    store.close();
    resources.stores.splice(resources.stores.indexOf(store), 1);
    const reopened = openSyncStore(path);
    resources.stores.push(reopened);
    const nextBase = await start(reopened);
    expect(reopened.workspaceId).toBe(identity);
    const pulled = await (await pull(nextBase, identity)).json();
    expect(pulled).toEqual({
      documents: [removed],
      checkpoint: { sequence: 2, token: expect.any(String) },
    });
    expect(JSON.parse(pulled.documents[0].payload)).toEqual({ id: "movie" });
    expect(
      await (
        await push(nextBase, identity, [
          { newDocumentState: removed, assumedMasterState: created },
        ])
      ).json(),
    ).toEqual([]);
    expect(
      await (await pull(nextBase, identity, 2, pulled.checkpoint.token)).json(),
    ).toEqual({
      documents: [],
      checkpoint: pulled.checkpoint,
    });
  });
});
