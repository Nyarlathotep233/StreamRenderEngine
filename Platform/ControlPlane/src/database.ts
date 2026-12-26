// Copyright Epic Games, Inc. All Rights Reserved.

import { DatabaseSync } from 'node:sqlite';
import crypto from 'crypto';
import {
    AppConfig,
    AuthSessionRecord,
    EmbedGrantRecord,
    ExternalPrincipalRecord,
    IntegrationClientRecord,
    IntegrationSessionRecord,
    ProjectConfig,
    ProjectRecord,
    ProjectValues,
    PublicSession,
    SessionRecord,
    SessionStatus,
    UserRecord
} from './types';
import { hashPassword } from './passwords';

const ACTIVE_STATUSES: SessionStatus[] = ['starting', 'ready', 'connected', 'idle', 'closing'];

function nowIso(): string {
    return new Date().toISOString();
}

function toPublicSession(row: SessionRecord): PublicSession {
    return {
        sessionId: row.id,
        status: row.status,
        streamerId: row.streamer_id,
        playerUrl: row.player_url,
        signallingUrl: row.signalling_url,
        forceTurn: row.force_turn === 1,
        pid: row.pid,
        startedAt: row.started_at,
        readyAt: row.ready_at,
        connectedAt: row.connected_at,
        lastHeartbeatAt: row.last_heartbeat_at,
        playerConnectionId: row.player_connection_id,
        playerAttachedAt: row.player_attached_at,
        playerDetachedAt: row.player_detached_at,
        disconnectDeadlineAt: row.disconnect_deadline_at,
        expiresAt: row.expires_at,
        logPath: row.log_path,
        error: row.error || undefined
    };
}

export class ControlPlaneStore {
    private readonly db: DatabaseSync;

    /** Clear only completed sessions when the deployment is idle or during log rotation. */
    pruneCompleteSessions(before: string): void {
        this.db.prepare("DELETE FROM sessions WHERE status IN ('closed','failed') AND updated_at < ?").run(before);
    }

    constructor(private readonly config: AppConfig) {
        this.db = new DatabaseSync(config.dbPath);
        this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    }

    migrate(): void {
        this.db.exec(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                applied_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS users (
                id TEXT PRIMARY KEY,
                username TEXT UNIQUE NOT NULL,
                password_hash TEXT NOT NULL,
                role TEXT NOT NULL CHECK(role IN ('admin', 'user')),
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS auth_sessions (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                token_hash TEXT UNIQUE NOT NULL,
                expires_at TEXT NOT NULL,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                ue_executable TEXT NOT NULL,
                default_width INTEGER NOT NULL,
                default_height INTEGER NOT NULL,
                extra_args_json TEXT NOT NULL,
                active INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL REFERENCES users(id),
                project_id TEXT NOT NULL REFERENCES projects(id),
                streamer_id TEXT NOT NULL UNIQUE,
                status TEXT NOT NULL,
                pid INTEGER,
                player_url TEXT NOT NULL,
                signalling_url TEXT NOT NULL,
                force_turn INTEGER NOT NULL,
                ue_executable TEXT NOT NULL,
                res_x INTEGER NOT NULL,
                res_y INTEGER NOT NULL,
                log_path TEXT,
                error TEXT,
                started_at TEXT,
                connected_at TEXT,
                last_heartbeat_at TEXT,
                expires_at TEXT NOT NULL,
                closed_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS worker_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS external_principals (
                id TEXT PRIMARY KEY,
                tenant_id TEXT NOT NULL,
                subject TEXT NOT NULL,
                user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                UNIQUE(tenant_id, subject)
            );

            CREATE TABLE IF NOT EXISTS integration_sessions (
                session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
                client_id TEXT NOT NULL,
                idempotency_key TEXT NOT NULL,
                tenant_id TEXT NOT NULL,
                subject TEXT NOT NULL,
                allowed_origin TEXT NOT NULL,
                capabilities_json TEXT NOT NULL,
                interaction_schema_version TEXT NOT NULL,
                created_at TEXT NOT NULL,
                UNIQUE(client_id, idempotency_key)
            );

            CREATE TABLE IF NOT EXISTS embed_grants (
                jti TEXT PRIMARY KEY,
                session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                expires_at TEXT NOT NULL,
                consumed_at TEXT,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS player_lifecycle_events (
                event_id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
                event_type TEXT NOT NULL,
                occurred_at TEXT NOT NULL,
                received_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_embed_grants_expiry ON embed_grants(expires_at);
            CREATE INDEX IF NOT EXISTS idx_player_lifecycle_events_received
                ON player_lifecycle_events(received_at);
        `);

        this.runMigration(1, () => {
            this.ensureColumn('projects', 'interaction_schema_version', "TEXT NOT NULL DEFAULT '1'");
            this.ensureColumn(
                'projects',
                'capabilities_json',
                `TEXT NOT NULL DEFAULT '["scene.camera.read","scene.camera.control"]'`
            );
            this.ensureColumn('sessions', 'ready_at', 'TEXT');
            this.ensureColumn('sessions', 'player_connection_id', 'TEXT');
            this.ensureColumn('sessions', 'player_event_at', 'TEXT');
            this.ensureColumn('sessions', 'player_attached_at', 'TEXT');
            this.ensureColumn('sessions', 'player_detached_at', 'TEXT');
            this.ensureColumn('sessions', 'disconnect_deadline_at', 'TEXT');
        });
        this.runMigration(2, () => {
            this.ensureColumn('sessions', 'process_started_at', 'TEXT');
            this.ensureColumn('sessions', 'process_executable', 'TEXT');
            this.db.exec(`
                CREATE TABLE IF NOT EXISTS integration_clients (
                    client_id TEXT PRIMARY KEY,
                    token_hash TEXT UNIQUE NOT NULL,
                    active INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    last_used_at TEXT
                );
            `);
        });
    }

    seedAdmin(): void {
        const count = this.db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
        if (count.count > 0) return;

        this.db
            .prepare(
                'INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)'
            )
            .run(
                crypto.randomUUID(),
                this.config.adminUsername,
                hashPassword(this.config.adminPassword),
                'admin',
                nowIso()
            );
    }

    hasAdministrator(): boolean {
        const row = this.db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get() as {
            count: number;
        };
        return row.count > 0;
    }

    createInitialAdmin(username: string, password: string): void {
        const count = this.db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
        if (count.count > 0) throw new Error('An administrator already exists.');
        this.db
            .prepare(
                'INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)'
            )
            .run(crypto.randomUUID(), username, hashPassword(password), 'admin', nowIso());
    }

    initializeProduct(username: string, password: string, project: ProjectValues): void {
        const userCount = this.db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
        const projectCount = this.db.prepare('SELECT COUNT(*) AS count FROM projects').get() as {
            count: number;
        };
        if (userCount.count > 0 || projectCount.count > 0) {
            throw new Error('Product setup has already initialized users or projects.');
        }
        const createdAt = nowIso();
        this.db.exec('BEGIN IMMEDIATE');
        try {
            this.db
                .prepare(
                    'INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)'
                )
                .run(crypto.randomUUID(), username, hashPassword(password), 'admin', createdAt);
            this.db
                .prepare(
                    `INSERT INTO projects (
                        id, name, ue_executable, default_width, default_height, extra_args_json,
                        interaction_schema_version, capabilities_json, active, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
                )
                .run(
                    crypto.randomUUID(),
                    project.name,
                    project.ueExecutable,
                    project.defaultResolution.width,
                    project.defaultResolution.height,
                    JSON.stringify(project.extraArgs),
                    project.interactionSchemaVersion,
                    JSON.stringify(project.capabilities),
                    createdAt
                );
            this.db.exec('COMMIT');
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    updateUserPassword(userId: string, password: string): boolean {
        const result = this.db
            .prepare('UPDATE users SET password_hash = ? WHERE id = ?')
            .run(hashPassword(password), userId);
        this.db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(userId);
        return result.changes === 1;
    }

    seedIntegrationClients(clients: Record<string, string>): void {
        const count = this.db.prepare('SELECT COUNT(*) AS count FROM integration_clients').get() as {
            count: number;
        };
        if (count.count > 0) return;
        const statement = this.db.prepare(
            `INSERT INTO integration_clients
             (client_id, token_hash, active, created_at, updated_at, last_used_at)
             VALUES (?, ?, 1, ?, ?, NULL)`
        );
        for (const [clientId, token] of Object.entries(clients)) {
            const createdAt = nowIso();
            statement.run(clientId, this.hashIntegrationToken(token), createdAt, createdAt);
        }
    }

    authenticateIntegrationClient(clientId: string, token: string): boolean {
        const result = this.db
            .prepare(
                `UPDATE integration_clients SET last_used_at = ?, updated_at = ?
                 WHERE client_id = ? AND token_hash = ? AND active = 1`
            )
            .run(nowIso(), nowIso(), clientId, this.hashIntegrationToken(token));
        return result.changes === 1;
    }

    createIntegrationClient(clientId: string): { clientId: string; token: string } {
        const token = crypto.randomBytes(32).toString('base64url');
        const createdAt = nowIso();
        this.db
            .prepare(
                `INSERT INTO integration_clients
                 (client_id, token_hash, active, created_at, updated_at, last_used_at)
                 VALUES (?, ?, 1, ?, ?, NULL)`
            )
            .run(clientId, this.hashIntegrationToken(token), createdAt, createdAt);
        return { clientId, token };
    }

    listIntegrationClients(): Array<Omit<IntegrationClientRecord, 'token_hash'>> {
        return this.db
            .prepare(
                `SELECT client_id, active, created_at, updated_at, last_used_at
                 FROM integration_clients ORDER BY client_id ASC`
            )
            .all() as unknown as Array<Omit<IntegrationClientRecord, 'token_hash'>>;
    }

    setIntegrationClientActive(clientId: string, active: boolean): boolean {
        const result = this.db
            .prepare('UPDATE integration_clients SET active = ?, updated_at = ? WHERE client_id = ?')
            .run(active ? 1 : 0, nowIso(), clientId);
        return result.changes === 1;
    }

    getOrCreateExternalUser(tenantId: string, subject: string): UserRecord {
        const existing = this.db
            .prepare('SELECT * FROM external_principals WHERE tenant_id = ? AND subject = ?')
            .get(tenantId, subject) as ExternalPrincipalRecord | undefined;
        if (existing) return this.getUserById(existing.user_id) as UserRecord;

        const principalId = crypto.randomUUID();
        const userId = crypto.randomUUID();
        const usernameHash = crypto
            .createHash('sha256')
            .update(`${tenantId}\0${subject}`)
            .digest('hex')
            .slice(0, 32);
        const createdAt = nowIso();

        this.db.exec('BEGIN IMMEDIATE');
        try {
            const raced = this.db
                .prepare('SELECT * FROM external_principals WHERE tenant_id = ? AND subject = ?')
                .get(tenantId, subject) as ExternalPrincipalRecord | undefined;
            if (raced) {
                this.db.exec('COMMIT');
                return this.getUserById(raced.user_id) as UserRecord;
            }
            this.db
                .prepare(
                    'INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)'
                )
                .run(
                    userId,
                    `external-${usernameHash}`,
                    hashPassword(crypto.randomBytes(32).toString('base64url')),
                    'user',
                    createdAt
                );
            this.db
                .prepare(
                    `INSERT INTO external_principals (id, tenant_id, subject, user_id, created_at)
                     VALUES (?, ?, ?, ?, ?)`
                )
                .run(principalId, tenantId, subject, userId, createdAt);
            this.db.exec('COMMIT');
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
        return this.getUserById(userId) as UserRecord;
    }

    countProjects(): number {
        const row = this.db.prepare('SELECT COUNT(*) AS count FROM projects').get() as { count: number };
        return row.count;
    }

    seedProjectsIfEmpty(projects: ProjectConfig[]): boolean {
        if (projects.length === 0 || this.countProjects() > 0) return false;

        const stmt = this.db.prepare(`
            INSERT INTO projects (
                id, name, ue_executable, default_width, default_height, extra_args_json,
                interaction_schema_version, capabilities_json, active, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        this.db.exec('BEGIN IMMEDIATE');
        try {
            if (this.countProjects() > 0) {
                this.db.exec('ROLLBACK');
                return false;
            }
            for (const project of projects) {
                stmt.run(
                    project.id,
                    project.name,
                    project.ueExecutable,
                    project.defaultResolution.width,
                    project.defaultResolution.height,
                    JSON.stringify(project.extraArgs),
                    project.interactionSchemaVersion,
                    JSON.stringify(project.capabilities),
                    project.active === false ? 0 : 1,
                    nowIso()
                );
            }
            this.db.exec('COMMIT');
            return true;
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    markStaleSessionsFailed(): void {
        this.db
            .prepare(
                `
            UPDATE sessions
            SET status = 'failed',
                error = COALESCE(error, 'ControlPlane restarted while this session was active.'),
                updated_at = ?
            WHERE status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})
        `
            )
            .run(nowIso(), ...ACTIVE_STATUSES);
    }

    getUserByUsername(username: string): UserRecord | undefined {
        return this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as
            | UserRecord
            | undefined;
    }

    getUserById(id: string): UserRecord | undefined {
        return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRecord | undefined;
    }

    createAuthSession(userId: string, tokenHash: string, expiresAt: string): void {
        this.db
            .prepare(
                'INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
            )
            .run(crypto.randomUUID(), userId, tokenHash, expiresAt, nowIso());
    }

    deleteAuthSession(tokenHash: string): void {
        this.db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
    }

    deleteExpiredAuthSessions(): void {
        this.db.prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(nowIso());
    }

    getAuthSession(tokenHash: string): AuthSessionRecord | undefined {
        return this.db
            .prepare('SELECT * FROM auth_sessions WHERE token_hash = ? AND expires_at > ?')
            .get(tokenHash, nowIso()) as AuthSessionRecord | undefined;
    }

    listProjects(): ProjectRecord[] {
        return this.db
            .prepare('SELECT * FROM projects WHERE active = 1 ORDER BY name ASC')
            .all() as unknown as ProjectRecord[];
    }

    listAllProjects(): ProjectRecord[] {
        return this.db
            .prepare('SELECT * FROM projects ORDER BY active DESC, name ASC')
            .all() as unknown as ProjectRecord[];
    }

    getAnyProject(id: string): ProjectRecord | undefined {
        return this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as ProjectRecord | undefined;
    }

    createProject(project: ProjectValues): ProjectRecord {
        const id = crypto.randomUUID();
        this.db
            .prepare(
                `INSERT INTO projects (
                    id, name, ue_executable, default_width, default_height, extra_args_json,
                    interaction_schema_version, capabilities_json, active, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
            )
            .run(
                id,
                project.name,
                project.ueExecutable,
                project.defaultResolution.width,
                project.defaultResolution.height,
                JSON.stringify(project.extraArgs),
                project.interactionSchemaVersion,
                JSON.stringify(project.capabilities),
                nowIso()
            );
        return this.getAnyProject(id) as ProjectRecord;
    }

    updateProject(id: string, project: ProjectValues): ProjectRecord | undefined {
        const result = this.db
            .prepare(
                `UPDATE projects SET
                    name = ?, ue_executable = ?, default_width = ?, default_height = ?,
                    extra_args_json = ?, interaction_schema_version = ?, capabilities_json = ?, updated_at = ?
                WHERE id = ?`
            )
            .run(
                project.name,
                project.ueExecutable,
                project.defaultResolution.width,
                project.defaultResolution.height,
                JSON.stringify(project.extraArgs),
                project.interactionSchemaVersion,
                JSON.stringify(project.capabilities),
                nowIso(),
                id
            );
        return result.changes > 0 ? this.getAnyProject(id) : undefined;
    }

    setProjectActive(id: string, active: boolean): ProjectRecord | undefined {
        const result = this.db
            .prepare('UPDATE projects SET active = ?, updated_at = ? WHERE id = ?')
            .run(active ? 1 : 0, nowIso(), id);
        return result.changes > 0 ? this.getAnyProject(id) : undefined;
    }

    getProject(id: string): ProjectRecord | undefined {
        return this.db.prepare('SELECT * FROM projects WHERE id = ? AND active = 1').get(id) as
            | ProjectRecord
            | undefined;
    }

    countActiveSessions(): number {
        const row = this.db
            .prepare(
                `
            SELECT COUNT(*) AS count FROM sessions
            WHERE status IN (${ACTIVE_STATUSES.filter((status) => status !== 'closing')
                .map(() => '?')
                .join(',')})
        `
            )
            .get(...ACTIVE_STATUSES.filter((status) => status !== 'closing')) as { count: number };
        return row.count;
    }

    createSession(params: {
        userId: string;
        project: ProjectRecord;
        publicBaseUrl: string;
        publicSignallingUrl: string;
        forceTurn: boolean;
        ttlMs: number;
    }): SessionRecord {
        const id = crypto.randomUUID();
        const streamerId = `session-${id}`;
        const createdAt = nowIso();
        const expiresAt = new Date(Date.now() + params.ttlMs).toISOString();
        const playerUrl = `${params.publicBaseUrl.replace(/\/$/, '')}/player?sessionId=${encodeURIComponent(id)}`;

        this.db
            .prepare(
                `
            INSERT INTO sessions (
                id, user_id, project_id, streamer_id, status, pid, player_url, signalling_url, force_turn,
                ue_executable, res_x, res_y, log_path, error, started_at, connected_at, last_heartbeat_at,
                expires_at, closed_at, created_at, updated_at, process_started_at, process_executable
            )
            VALUES (?, ?, ?, ?, 'starting', NULL, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?, NULL, ?, ?, NULL, NULL)
        `
            )
            .run(
                id,
                params.userId,
                params.project.id,
                streamerId,
                playerUrl,
                params.publicSignallingUrl,
                params.forceTurn ? 1 : 0,
                params.project.ue_executable,
                params.project.default_width,
                params.project.default_height,
                expiresAt,
                createdAt,
                createdAt
            );

        return this.getSession(id) as SessionRecord;
    }

    getIntegrationSession(clientId: string, idempotencyKey: string): SessionRecord | undefined {
        return this.db
            .prepare(
                `SELECT sessions.* FROM sessions
                 JOIN integration_sessions ON integration_sessions.session_id = sessions.id
                 WHERE integration_sessions.client_id = ? AND integration_sessions.idempotency_key = ?`
            )
            .get(clientId, idempotencyKey) as SessionRecord | undefined;
    }

    getIntegrationMetadata(sessionId: string): IntegrationSessionRecord | undefined {
        return this.db.prepare('SELECT * FROM integration_sessions WHERE session_id = ?').get(sessionId) as
            | IntegrationSessionRecord
            | undefined;
    }

    createIntegrationMetadata(values: Omit<IntegrationSessionRecord, 'created_at'>): void {
        this.db
            .prepare(
                `INSERT INTO integration_sessions (
                    session_id, client_id, idempotency_key, tenant_id, subject, allowed_origin,
                    capabilities_json, interaction_schema_version, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
                values.session_id,
                values.client_id,
                values.idempotency_key,
                values.tenant_id,
                values.subject,
                values.allowed_origin,
                values.capabilities_json,
                values.interaction_schema_version,
                nowIso()
            );
    }

    createEmbedGrant(jti: string, sessionId: string, expiresAt: string): void {
        this.db
            .prepare(
                'INSERT INTO embed_grants (jti, session_id, expires_at, consumed_at, created_at) VALUES (?, ?, ?, NULL, ?)'
            )
            .run(jti, sessionId, expiresAt, nowIso());
    }

    consumeEmbedGrant(jti: string, sessionId: string): boolean {
        const result = this.db
            .prepare(
                `UPDATE embed_grants SET consumed_at = ?
                 WHERE jti = ? AND session_id = ? AND consumed_at IS NULL AND expires_at > ?`
            )
            .run(nowIso(), jti, sessionId, nowIso());
        return result.changes === 1;
    }

    getEmbedGrant(jti: string): EmbedGrantRecord | undefined {
        return this.db.prepare('SELECT * FROM embed_grants WHERE jti = ?').get(jti) as
            | EmbedGrantRecord
            | undefined;
    }

    deleteExpiredEmbedGrants(): void {
        this.db.prepare('DELETE FROM embed_grants WHERE expires_at < ?').run(nowIso());
    }

    getSession(id: string): SessionRecord | undefined {
        return this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as SessionRecord | undefined;
    }

    getPublicSession(id: string): PublicSession | undefined {
        const row = this.getSession(id);
        return row ? toPublicSession(row) : undefined;
    }

    listSessions(): PublicSession[] {
        return (
            this.db
                .prepare('SELECT * FROM sessions ORDER BY created_at DESC LIMIT 200')
                .all() as unknown as SessionRecord[]
        ).map(toPublicSession);
    }

    listActiveSessionRecords(): SessionRecord[] {
        return this.db
            .prepare(
                `
            SELECT * FROM sessions
            WHERE status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})
            ORDER BY created_at ASC
        `
            )
            .all(...ACTIVE_STATUSES) as unknown as SessionRecord[];
    }

    updateSession(
        id: string,
        values: Partial<{
            status: SessionStatus;
            pid: number | null;
            log_path: string | null;
            error: string | null;
            started_at: string | null;
            process_started_at: string | null;
            process_executable: string | null;
            connected_at: string | null;
            ready_at: string | null;
            last_heartbeat_at: string | null;
            player_connection_id: string | null;
            player_event_at: string | null;
            player_attached_at: string | null;
            player_detached_at: string | null;
            disconnect_deadline_at: string | null;
            closed_at: string | null;
        }>
    ): void {
        const entries = Object.entries(values).filter(([, value]) => value !== undefined);
        if (entries.length === 0) return;

        const assignments = entries.map(([key]) => `${key} = ?`).join(', ');
        const params = entries.map(([, value]) => value);
        this.db
            .prepare(`UPDATE sessions SET ${assignments}, updated_at = ? WHERE id = ?`)
            .run(...params, nowIso(), id);
    }

    markHeartbeat(id: string): SessionRecord | undefined {
        const current = this.getSession(id);
        if (!current) return undefined;
        this.updateSession(id, { last_heartbeat_at: nowIso() });
        return this.getSession(id);
    }

    applyPlayerLifecycleEvent(event: {
        eventId: string;
        type: 'player.attached' | 'player.detached';
        sessionId: string;
        streamerId: string;
        connectionId: string;
        occurredAt: string;
        disconnectDeadlineAt: string;
    }): { accepted: boolean; reason?: string; session?: SessionRecord } {
        this.db.exec('BEGIN IMMEDIATE');
        try {
            const duplicate = this.db
                .prepare('SELECT event_id FROM player_lifecycle_events WHERE event_id = ?')
                .get(event.eventId);
            if (duplicate) {
                this.db.exec('COMMIT');
                return { accepted: true, reason: 'duplicate', session: this.getSession(event.sessionId) };
            }

            const session = this.getSession(event.sessionId);
            if (!session) {
                this.db.exec('ROLLBACK');
                return { accepted: false, reason: 'session-not-found' };
            }
            if (session.streamer_id !== event.streamerId) {
                this.db.exec('ROLLBACK');
                return { accepted: false, reason: 'streamer-mismatch' };
            }

            this.db
                .prepare(
                    `INSERT INTO player_lifecycle_events
                     (event_id, session_id, event_type, occurred_at, received_at)
                     VALUES (?, ?, ?, ?, ?)`
                )
                .run(event.eventId, event.sessionId, event.type, event.occurredAt, nowIso());

            if (session.player_event_at && event.occurredAt <= session.player_event_at) {
                this.db.exec('COMMIT');
                return { accepted: true, reason: 'stale', session: this.getSession(event.sessionId) };
            }
            if (['closing', 'closed', 'failed'].includes(session.status)) {
                this.db.exec('COMMIT');
                return { accepted: true, reason: 'inactive', session: this.getSession(event.sessionId) };
            }

            if (event.type === 'player.attached') {
                this.db
                    .prepare(
                        `UPDATE sessions SET
                            status = 'connected', player_connection_id = ?, player_event_at = ?,
                            player_attached_at = ?, player_detached_at = NULL,
                            disconnect_deadline_at = NULL,
                            connected_at = COALESCE(connected_at, ?), updated_at = ?
                         WHERE id = ?`
                    )
                    .run(
                        event.connectionId,
                        event.occurredAt,
                        event.occurredAt,
                        event.occurredAt,
                        nowIso(),
                        event.sessionId
                    );
            } else {
                if (session.player_connection_id && session.player_connection_id !== event.connectionId) {
                    this.db.exec('COMMIT');
                    return {
                        accepted: true,
                        reason: 'superseded-connection',
                        session: this.getSession(event.sessionId)
                    };
                }
                this.db
                    .prepare(
                        `UPDATE sessions SET
                            status = 'idle', player_connection_id = ?, player_event_at = ?,
                            player_detached_at = ?, disconnect_deadline_at = ?, updated_at = ?
                         WHERE id = ?`
                    )
                    .run(
                        event.connectionId,
                        event.occurredAt,
                        event.occurredAt,
                        event.disconnectDeadlineAt,
                        nowIso(),
                        event.sessionId
                    );
            }
            this.db.exec('COMMIT');
            return { accepted: true, session: this.getSession(event.sessionId) };
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    claimExpiredPlayerDisconnect(id: string, expectedDeadline: string, reason: string): boolean {
        const timestamp = nowIso();
        const result = this.db
            .prepare(
                `UPDATE sessions SET status = 'closing', error = ?, updated_at = ?
                 WHERE id = ? AND status = 'idle'
                   AND disconnect_deadline_at = ? AND disconnect_deadline_at <= ?`
            )
            .run(reason, timestamp, id, expectedDeadline, timestamp);
        return result.changes === 1;
    }

    claimExpiredPlayerAttach(id: string, expectedReadyAt: string, reason: string): boolean {
        const result = this.db
            .prepare(
                `UPDATE sessions SET status = 'closing', error = ?, updated_at = ?
                 WHERE id = ? AND status = 'ready' AND ready_at = ?
                   AND player_attached_at IS NULL`
            )
            .run(reason, nowIso(), id, expectedReadyAt);
        return result.changes === 1;
    }

    deleteOldPlayerLifecycleEvents(): void {
        this.db
            .prepare('DELETE FROM player_lifecycle_events WHERE received_at < ?')
            .run(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
    }

    toPublicSession(row: SessionRecord): PublicSession {
        return toPublicSession(row);
    }

    close(): void {
        this.db.close();
    }

    checkpoint(): void {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    }

    private runMigration(version: number, apply: () => void): void {
        const applied = this.db
            .prepare('SELECT 1 AS value FROM schema_migrations WHERE version = ?')
            .get(version) as { value: number } | undefined;
        if (applied) return;
        this.db.exec('BEGIN IMMEDIATE');
        try {
            apply();
            this.db
                .prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)')
                .run(version, nowIso());
            this.db.exec('COMMIT');
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    private hashIntegrationToken(token: string): string {
        return crypto.createHash('sha256').update(token).digest('hex');
    }

    private ensureColumn(table: string, column: string, definition: string): void {
        const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{
            name: string;
        }>;
        if (!columns.some((item) => item.name === column)) {
            this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        }
    }
}
