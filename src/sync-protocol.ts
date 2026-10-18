import { sha256 } from "js-sha256";
import { z } from "zod";
import { parseArchive } from "./archive.js";
import type { Competition } from "./types.js";

export interface CompetitionRecord {
  id: string;
  payload: string;
  changeId: string;
  conflictOf: string | null;
}

export interface SyncDocument extends CompetitionRecord {
  _deleted: boolean;
}

export interface SyncCheckpoint {
  sequence: number;
  token: string;
}

export interface SyncPushRow {
  newDocumentState: SyncDocument;
  assumedMasterState?: SyncDocument;
}

export function competitionKey(id: string): string {
  return sha256(id);
}

export function competitionRecord(
  competition: Competition,
  changeId: string,
  conflictOf: string | null = null,
): CompetitionRecord {
  return {
    id: competitionKey(competition.id),
    payload: JSON.stringify(competition),
    changeId,
    conflictOf,
  };
}

// Deletion markers retain identity, not film metadata or answers.
export function deletionRecord(
  record: CompetitionRecord,
  changeId: string,
): SyncDocument {
  const { id } = JSON.parse(record.payload) as Pick<Competition, "id">;
  return {
    ...record,
    payload: JSON.stringify({ id }),
    changeId,
    _deleted: true,
  };
}

const documentSchema = z
  .object({
    id: z.string().regex(/^[a-f0-9]{64}$/),
    payload: z.string(),
    changeId: z.string().uuid(),
    conflictOf: z.string().min(1).nullable(),
    _deleted: z.boolean(),
  })
  .strict();

export function parseSyncDocument(value: unknown): SyncDocument {
  const document = documentSchema.parse(value);
  const payload: unknown = JSON.parse(document.payload);
  const competition = document._deleted
    ? z
        .object({ id: z.string().min(1) })
        .strict()
        .parse(payload)
    : parseArchive({ version: 1, competitions: [payload] })[0];
  if (document.id !== competitionKey(competition.id)) {
    throw new Error("The competition ID does not match its sync key.");
  }
  return document;
}

export function equalSyncContent(a: SyncDocument, b: SyncDocument): boolean {
  return (
    a.id === b.id &&
    a._deleted === b._deleted &&
    a.payload === b.payload &&
    a.conflictOf === b.conflictOf
  );
}

// All peers derive the same copy ID, so a repeated conflict cannot duplicate it.
export function conflictCopy(document: SyncDocument): CompetitionRecord {
  const competition = JSON.parse(document.payload) as Competition;
  const id = `conflict-${sha256(`${competition.id}\0${document.changeId}`)}`;
  return competitionRecord(
    { ...competition, id, name: `${competition.name} (conflict copy)` },
    document.changeId,
    competition.id,
  );
}

export function isInitialConflictCopy(document: CompetitionRecord): boolean {
  return (
    document.conflictOf !== null &&
    document.id ===
      competitionKey(
        `conflict-${sha256(`${document.conflictOf}\0${document.changeId}`)}`,
      )
  );
}
