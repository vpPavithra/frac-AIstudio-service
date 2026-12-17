// Storage for FRACs (`fracs` table) and their version snapshots (`frac_versions`). Used by FracService
// and ReviewService (open-in-creator). Built by repositories/index.ts.
import type { Pool } from "pg";
import type { Frac, FracVersion } from "../models/frac.model.ts";
import type { FracReportRecord } from "../models/usage-report.model.ts";
import { LIMITS } from "../config/constants.ts";
import { byNewest, clone, iso } from "./row-helpers.ts";

// FRAC documents and their version snapshots. The FRAC lives in `doc`; the other columns are copies
// for listing and indexing. The memory store runs tests and local work without Postgres.

/** FRAC storage. Reads do not check the owner; services do that after `get`. */
export interface FracRepository {
  insert(frac: Frac): Promise<void>;
  update(frac: Frac): Promise<void>;
  get(id: string): Promise<Frac | null>;
  listByOwner(ownerId: string): Promise<Frac[]>;
  /** Every user's FRACs without their content, newest edit first. Only for the cost report, which is not scoped to an owner. */
  listForReport(): Promise<FracReportRecord[]>;
  /** The owner's FRACs whose position (cadre) equals `cadre`, ignoring case and surrounding spaces; newest first. */
  findByCadre(ownerId: string, cadre: string): Promise<Frac[]>;
  /**
   * Saves a full copy of the FRAC as a new version, labelled with `reason` (e.g. "Expert check"), and drops the oldest
   * versions beyond LIMITS.maxVersionsPerFrac so a busy FRAC cannot grow without bound.
   */
  snapshot(frac: Frac, reason: string): Promise<void>;
  /** Removes the FRAC and its versions (frac_versions cascades on Postgres). */
  delete(id: string): Promise<void>;
  /** Version list (no documents), newest first. */
  versions(fracId: string): Promise<FracVersion[]>;
  version(fracId: string, versionId: number): Promise<Frac | null>;
}

interface FracReportDbRow {
  id: string;
  owner_id: string;
  cadre: string;
  state: string;
  step: number;
  imported: string | null;
  roles: number;
  competencies: number;
  /** COUNT comes back as a string. */
  activities: string;
  findings: FracReportRecord["findings"];
  created_at: Date;
  updated_at: Date;
}

/** Postgres implementation. The whole Frac is stored as JSONB in `doc`. */
export class PgFracRepository implements FracRepository {
  constructor(private readonly pool: Pool) {}

  async insert(f: Frac): Promise<void> {
    await this.pool.query(
      `INSERT INTO fracs (id, owner_id, cadre, state, step, doc, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [f.id, f.ownerId, f.cadre, f.state, f.step, f, f.createdAt, f.updatedAt],
    );
  }

  async update(f: Frac): Promise<void> {
    await this.pool.query(
      `UPDATE fracs SET cadre = $2, state = $3, step = $4, doc = $5, updated_at = $6 WHERE id = $1`,
      [f.id, f.cadre, f.state, f.step, f, f.updatedAt],
    );
  }

  async get(id: string): Promise<Frac | null> {
    const { rows } = await this.pool.query<{ doc: Frac }>(`SELECT doc FROM fracs WHERE id = $1`, [id]);
    return rows[0]?.doc ?? null;
  }

  async listByOwner(ownerId: string): Promise<Frac[]> {
    const { rows } = await this.pool.query<{ doc: Frac }>(
      `SELECT doc FROM fracs WHERE owner_id = $1 ORDER BY updated_at DESC`,
      [ownerId],
    );
    return rows.map((r) => r.doc);
  }

  async listForReport(): Promise<FracReportRecord[]> {
    // Counted in the database: a doc can be 1 MB, and this reads every FRAC
    const { rows } = await this.pool.query<FracReportDbRow>(
      `SELECT id, owner_id, cadre, state, step, created_at, updated_at, doc->>'imported' AS imported,
         jsonb_array_length(doc->'roles') AS roles, jsonb_array_length(doc->'competencies') AS competencies,
         (SELECT COUNT(*) FROM jsonb_path_query(doc, '$.roles[*].activities[*]')) AS activities,
         doc->'review'->'findings' AS findings
       FROM fracs ORDER BY updated_at DESC`,
    );
    return rows.map((r) => ({
      id: r.id, ownerId: r.owner_id, cadre: r.cadre, state: r.state, step: r.step, imported: r.imported,
      counts: { roles: r.roles, activities: Number(r.activities), competencies: r.competencies },
      findings: r.findings,
      createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    }));
  }

  async findByCadre(ownerId: string, cadre: string): Promise<Frac[]> {
    const { rows } = await this.pool.query<{ doc: Frac }>(
      `SELECT doc FROM fracs WHERE owner_id = $1 AND lower(trim(cadre)) = lower(trim($2)) ORDER BY updated_at DESC`,
      [ownerId, cadre],
    );
    return rows.map((r) => r.doc);
  }

  async snapshot(f: Frac, reason: string): Promise<void> {
    await this.pool.query(`INSERT INTO frac_versions (frac_id, step, reason, doc) VALUES ($1, $2, $3, $4)`, [f.id, f.step, reason, f]);
    // Then keep the newest maxVersionsPerFrac. Two plain statements (pg-mem has no data-modifying CTEs); if the prune
    // ever failed, the only effect would be a few extra old versions until the next snapshot
    await this.pool.query(
      `DELETE FROM frac_versions WHERE frac_id = $1 AND id IN (
         SELECT id FROM frac_versions WHERE frac_id = $1 ORDER BY id DESC OFFSET $2)`,
      [f.id, LIMITS.maxVersionsPerFrac],
    );
  }

  async delete(id: string): Promise<void> {
    await this.pool.query(`DELETE FROM fracs WHERE id = $1`, [id]);
  }

  async versions(fracId: string): Promise<FracVersion[]> {
    const { rows } = await this.pool.query<{ id: string; step: number; reason: string; created_at: Date }>(
      `SELECT id, step, reason, created_at FROM frac_versions WHERE frac_id = $1 ORDER BY id DESC`,
      [fracId],
    );
    return rows.map((r) => ({ id: Number(r.id), fracId, step: r.step, reason: r.reason, createdAt: iso(r.created_at) }));
  }

  async version(fracId: string, versionId: number): Promise<Frac | null> {
    const { rows } = await this.pool.query<{ doc: Frac }>(
      `SELECT doc FROM frac_versions WHERE frac_id = $1 AND id = $2`,
      [fracId, versionId],
    );
    return rows[0]?.doc ?? null;
  }
}

/** In-memory implementation for tests and FRAC_STUDIO_STORE=memory. Copies on the way in and out. */
export class MemoryFracRepository implements FracRepository {
  private readonly rows = new Map<string, Frac>();
  private readonly snapshots: (FracVersion & { doc: Frac })[] = [];
  private seq = 0;

  async insert(frac: Frac): Promise<void> {
    this.rows.set(frac.id, clone(frac));
  }

  async update(frac: Frac): Promise<void> {
    this.rows.set(frac.id, clone(frac));
  }

  async get(id: string): Promise<Frac | null> {
    const row = this.rows.get(id);
    return row ? clone(row) : null;
  }

  async listByOwner(ownerId: string): Promise<Frac[]> {
    return [...this.rows.values()]
      .filter((f) => f.ownerId === ownerId)
      .map((f) => ({ f, at: f.updatedAt }))
      .sort(byNewest)
      .map(({ f }) => clone(f));
  }

  async listForReport(): Promise<FracReportRecord[]> {
    return [...this.rows.values()]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((f) => ({
        id: f.id, ownerId: f.ownerId, cadre: f.cadre, state: f.state, step: f.step, imported: f.imported ?? null,
        counts: { roles: f.roles.length, activities: f.roles.reduce((n, r) => n + r.activities.length, 0), competencies: f.competencies.length },
        findings: clone(f.review?.findings ?? null),
        createdAt: f.createdAt, updatedAt: f.updatedAt,
      }));
  }

  async findByCadre(ownerId: string, cadre: string): Promise<Frac[]> {
    const wanted = cadre.trim().toLowerCase();
    return (await this.listByOwner(ownerId)).filter((f) => f.cadre.trim().toLowerCase() === wanted);
  }

  async snapshot(frac: Frac, reason: string): Promise<void> {
    this.seq++;
    this.snapshots.push({
      id: this.seq,
      fracId: frac.id,
      step: frac.step,
      reason,
      createdAt: new Date().toISOString(),
      doc: clone(frac),
    });
    const mine = this.snapshots.filter((v) => v.fracId === frac.id).sort((a, b) => b.id - a.id);
    const dropped = new Set(mine.slice(LIMITS.maxVersionsPerFrac).map((v) => v.id));
    if (dropped.size) this.snapshots.splice(0, this.snapshots.length, ...this.snapshots.filter((v) => !dropped.has(v.id)));
  }

  async delete(id: string): Promise<void> {
    this.rows.delete(id);
    this.snapshots.splice(0, this.snapshots.length, ...this.snapshots.filter((v) => v.fracId !== id));
  }

  async versions(fracId: string): Promise<FracVersion[]> {
    return this.snapshots
      .filter((v) => v.fracId === fracId)
      .sort((a, b) => b.id - a.id)
      .map(({ doc: _doc, ...meta }) => meta);
  }

  async version(fracId: string, versionId: number): Promise<Frac | null> {
    const hit = this.snapshots.find((v) => v.fracId === fracId && v.id === versionId);
    return hit ? clone(hit.doc) : null;
  }
}
