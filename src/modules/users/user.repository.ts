import { PoolClient } from 'pg';
import { query } from '../../config/database';

export interface UserRecord {
  id: string;
  name: string;
  email: string;
  createdAt: Date;
  updatedAt: Date;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  created_at: Date;
  updated_at: Date;
}

function mapUserRow(row: UserRow): UserRecord {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class UserRepository {
  async findById(userId: string, client?: PoolClient): Promise<UserRecord | null> {
    const sql = `
      SELECT id, name, email, created_at, updated_at
      FROM users
      WHERE id = $1
    `;
    const result = client
      ? await client.query<UserRow>(sql, [userId])
      : await query<UserRow>(sql, [userId]);

    const row = result.rows[0];
    return row ? mapUserRow(row) : null;
  }

  async findByIds(userIds: readonly string[], client?: PoolClient): Promise<UserRecord[]> {
    if (userIds.length === 0) {
      return [];
    }

    const sql = `
      SELECT id, name, email, created_at, updated_at
      FROM users
      WHERE id = ANY($1::uuid[])
    `;
    const result = client
      ? await client.query<UserRow>(sql, [[...userIds]])
      : await query<UserRow>(sql, [[...userIds]]);

    return result.rows.map(mapUserRow);
  }

  async existsById(userId: string): Promise<boolean> {
    const result = await query<{ exists: boolean }>(
      'SELECT EXISTS(SELECT 1 FROM users WHERE id = $1) AS exists',
      [userId],
    );
    return result.rows[0]?.exists === true;
  }

  async findAll(): Promise<UserRecord[]> {
    const result = await query<UserRow>(
      `
        SELECT id, name, email, created_at, updated_at
        FROM users
        ORDER BY created_at DESC
        LIMIT 100
      `,
    );
    return result.rows.map(mapUserRow);
  }

  async create(input: { name: string; email: string }): Promise<UserRecord> {
    const result = await query<UserRow>(
      `
        INSERT INTO users (name, email)
        VALUES ($1, $2)
        RETURNING id, name, email, created_at, updated_at
      `,
      [input.name, input.email.toLowerCase()],
    );

    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to create user');
    }

    return mapUserRow(row);
  }
}

export const userRepository = new UserRepository();
