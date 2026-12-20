import { Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import type { OnModuleDestroy } from "@nestjs/common";
import { Pool } from "pg";
import type { PoolClient, QueryResultRow } from "pg";

@Injectable()
export class Database implements OnModuleDestroy {
  private readonly pool = process.env.DATABASE_URL
    ? new Pool({
        connectionString: process.env.DATABASE_URL,
        max: 5,
        connectionTimeoutMillis: 2000,
        query_timeout: 2000,
      })
    : null;

  constructor() {
    this.pool?.on("error", () => new Logger(Database.name).warn("An idle database connection closed unexpectedly."));
  }

  private get connection(): Pool {
    if (!this.pool) throw new ServiceUnavailableException("Database is unavailable.");
    return this.pool;
  }

  query<T extends QueryResultRow = QueryResultRow>(sql: string, values: unknown[] = []) {
    return this.connection.query<T>(sql, values);
  }

  async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.connection.connect();
    try {
      await client.query("BEGIN");
      const result = await operation(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async isReady(): Promise<boolean> {
    if (!this.pool) return false;
    try {
      const result = await this.pool.query<{ ready: boolean }>(`
        SELECT EXISTS (
          SELECT 1 FROM schema_migration WHERE name = '0018_staff_password_recovery.sql'
        ) AS ready
      `);
      return result.rows[0]?.ready === true;
    } catch {
      return false;
    }
  }

  async assertProductionAccess(): Promise<void> {
    const restricted = await this.query<{ permitted: boolean }>(`
      SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls)
        AND NOT has_database_privilege(current_user, current_database(), 'CREATE')
        AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
        AND NOT EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public' AND c.relkind IN ('r','p','S','v','m')
            AND pg_has_role(c.relowner, 'MEMBER')
        )
        AND NOT EXISTS (
          SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='public'
            AND (c.relname IN ('audit_log', 'pharmacy_review_event', 'tech_ticket_event', 'inpatient_task_event', 'inpatient_command', 'inpatient_custody_claim', 'bed_transfer', 'stock_movement', 'inventory_goods_receipt', 'inventory_command', 'inventory_batch_event')
              OR c.oid IN (SELECT inhrelid FROM pg_inherits WHERE inhparent='public.audit_log'::regclass))
            AND (has_table_privilege(c.oid, 'DELETE,TRUNCATE') OR has_any_column_privilege(c.oid, 'UPDATE'))
        ) AS permitted
      FROM pg_roles WHERE rolname=current_user
    `).catch(() => null);
    if (!restricted?.rows[0]?.permitted || !await this.isReady()) {
      throw new Error("Production requires a migrated database and a restricted runtime role.");
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }
}
