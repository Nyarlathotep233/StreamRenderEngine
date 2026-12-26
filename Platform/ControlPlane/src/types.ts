// Copyright Epic Games, Inc. All Rights Reserved.

export const SessionStatuses = [
    'starting',
    'ready',
    'connected',
    'idle',
    'closing',
    'closed',
    'failed'
] as const;
export type SessionStatus = (typeof SessionStatuses)[number];

export type UserRole = 'admin' | 'user';

export interface ResolutionConfig {
    width: number;
    height: number;
}

export interface ProjectValues {
    name: string;
    ueExecutable: string;
    defaultResolution: ResolutionConfig;
    extraArgs: string[];
    interactionSchemaVersion: string;
    capabilities: string[];
}

export interface ProjectConfig extends ProjectValues {
    id: string;
    active?: boolean;
}

export interface AppConfig {
    host: string;
    port: number;
    dataDir: string;
    dbPath: string;
    productMode: boolean;
    setupMode: boolean;
    setupToken?: string;
    deploymentFile?: string;
    publicBaseUrl: string;
    publicSignallingUrl: string;
    wilburStreamerUrl: string;
    wilburRestUrl?: string;
    maxUeInstances: number;
    minFreeGpuMemoryMiB: number;
    requireNvidiaGpu: boolean;
    mediaPortMin: number;
    mediaPortMax: number;
    sessionTtlMs: number;
    idleTimeoutMs: number;
    readyTimeoutMs: number;
    heartbeatGraceMs: number;
    playerDisconnectGraceMs: number;
    playerAttachTimeoutMs: number;
    logRetentionDays: number;
    forceTurn: boolean;
    cookieName: string;
    secureCookies: boolean;
    trustProxyHops: number;
    adminUsername: string;
    adminPassword: string;
    integrationClients: Record<string, string>;
    allowedEmbedOrigins: string[];
    ticketPrivateKeyPath?: string;
    ticketIssuer: string;
    ticketAudience: string;
    embedGrantTtlMs: number;
    embedAccessTtlMs: number;
    wsTicketTtlMs: number;
    wilburEventSecret?: string;
    localShutdownToken?: string;
    projectsFile?: string;
}

export interface UserRecord {
    id: string;
    username: string;
    password_hash: string;
    role: UserRole;
    created_at: string;
}

export interface ProjectRecord {
    id: string;
    name: string;
    ue_executable: string;
    default_width: number;
    default_height: number;
    extra_args_json: string;
    interaction_schema_version: string;
    capabilities_json: string;
    active: number;
    updated_at: string;
}

export interface SessionRecord {
    id: string;
    user_id: string;
    project_id: string;
    streamer_id: string;
    status: SessionStatus;
    pid: number | null;
    player_url: string;
    signalling_url: string;
    force_turn: number;
    ue_executable: string;
    res_x: number;
    res_y: number;
    log_path: string | null;
    error: string | null;
    started_at: string | null;
    process_started_at: string | null;
    process_executable: string | null;
    ready_at: string | null;
    connected_at: string | null;
    last_heartbeat_at: string | null;
    player_connection_id: string | null;
    player_event_at: string | null;
    player_attached_at: string | null;
    player_detached_at: string | null;
    disconnect_deadline_at: string | null;
    expires_at: string;
    closed_at: string | null;
    created_at: string;
    updated_at: string;
}

export interface IntegrationClientRecord {
    client_id: string;
    token_hash: string;
    active: number;
    created_at: string;
    updated_at: string;
    last_used_at: string | null;
}

export interface PublicSession {
    sessionId: string;
    status: SessionStatus;
    streamerId: string;
    playerUrl: string;
    signallingUrl: string;
    forceTurn: boolean;
    pid: number | null;
    startedAt: string | null;
    readyAt: string | null;
    connectedAt: string | null;
    lastHeartbeatAt: string | null;
    playerConnectionId: string | null;
    playerAttachedAt: string | null;
    playerDetachedAt: string | null;
    disconnectDeadlineAt: string | null;
    expiresAt: string;
    logPath: string | null;
    error?: string;
}

export interface AuthSessionRecord {
    id: string;
    user_id: string;
    token_hash: string;
    expires_at: string;
    created_at: string;
}

export interface ExternalPrincipalRecord {
    id: string;
    tenant_id: string;
    subject: string;
    user_id: string;
    created_at: string;
}

export interface IntegrationSessionRecord {
    session_id: string;
    client_id: string;
    idempotency_key: string;
    tenant_id: string;
    subject: string;
    allowed_origin: string;
    capabilities_json: string;
    interaction_schema_version: string;
    created_at: string;
}

export interface EmbedGrantRecord {
    jti: string;
    session_id: string;
    expires_at: string;
    consumed_at: string | null;
    created_at: string;
}

export interface EmbedPrincipal {
    sessionId: string;
    subject: string;
    tenantId: string;
    parentOrigin: string;
    capabilities: string[];
    interactionSchemaVersion: string;
}
