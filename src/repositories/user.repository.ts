// Storage for user display names (`frac_studio_users`, migration 012), for the cost report only. Written by
// middleware/remember-user.ts from the name the uiproxy sends; never used for identity or access. Built by index.ts.
import type { Pool } from "pg";

export interface UserRepository {
  /** Saves the user's current display name. */
  remember(id: string, name: string): Promise<void>;
  /** Every known user id with its name. */
  names(): Promise<Map<string, string>>;
}

export class PgUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async remember(id: string, name: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO frac_studio_users (id, name, last_seen_at) VALUES ($1, $2, now())
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, last_seen_at = EXCLUDED.last_seen_at`,
      [id, name],
    );
  }

  async names(): Promise<Map<string, string>> {
    const { rows } = await this.pool.query<{ id: string; name: string }>(`SELECT id, name FROM frac_studio_users`);
    return new Map(rows.map((r) => [r.id, r.name]));
  }
}

export class MemoryUserRepository implements UserRepository {
  private readonly byId = new Map<string, string>();

  async remember(id: string, name: string): Promise<void> {
    this.byId.set(id, name);
  }

  async names(): Promise<Map<string, string>> {
    return new Map(this.byId);
  }
}
