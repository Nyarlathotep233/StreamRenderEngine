// Copyright Epic Games, Inc. All Rights Reserved.

import crypto, { KeyObject } from 'crypto';
import fs from 'fs';
import type { IncomingMessage } from 'http';
import type {
    IPlayerSubscriptionAuthRequest,
    IServerConfig
} from '@epicgames-ps/lib-pixelstreamingsignalling-ue5.7';
import { Logger } from '@epicgames-ps/lib-pixelstreamingsignalling-ue5.7';

interface PlayerTicketClaims {
    iss: string;
    aud: string;
    type: 'ws-ticket';
    iat: number;
    exp: number;
    jti: string;
    sid: string;
    origin: string;
    streamerId: string;
}

export interface PlayerLifecycleIdentity {
    sessionId: string;
    streamerId: string;
    connectionId: string;
}

interface TicketHeader {
    alg: 'EdDSA';
    typ: 'JWT';
}

function isString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

function parsePart<T>(value: string): T {
    return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T;
}

function safeEqual(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export class PlayerAuth {
    private readonly publicKey: KeyObject;
    private readonly requestClaims = new WeakMap<IncomingMessage, PlayerTicketClaims>();
    private readonly consumedTickets = new Map<string, number>();

    constructor(
        publicKeyPath: string,
        private readonly issuer: string,
        private readonly audience: string
    ) {
        this.publicKey = crypto.createPublicKey(fs.readFileSync(publicKeyPath));
        if (this.publicKey.asymmetricKeyType !== 'ed25519') {
            throw new Error('Player authentication public key must be Ed25519.');
        }
    }

    wsOptions(): NonNullable<IServerConfig['playerWsOptions']> {
        return {
            verifyClient: (info, done) => {
                try {
                    const token = this.extractTicket(info.req.headers['sec-websocket-protocol']);
                    const claims = this.verifyTicket(token);
                    const requestOrigin = info.req.headers.origin || '';
                    if (!safeEqual(requestOrigin, claims.origin)) {
                        throw new Error('WebSocket origin is not authorized.');
                    }
                    this.cleanupConsumedTickets();
                    if (this.consumedTickets.has(claims.jti)) {
                        throw new Error('WebSocket ticket has already been used.');
                    }
                    this.consumedTickets.set(claims.jti, claims.exp);
                    this.requestClaims.set(info.req, claims);
                    done(true);
                } catch (error) {
                    Logger.warn(
                        `Rejected player WebSocket: ${error instanceof Error ? error.message : String(error)}`
                    );
                    done(false, 401, 'Unauthorized');
                }
            },
            handleProtocols: (protocols) => {
                if (!protocols.has('pixel-streaming')) {
                    throw new Error('The pixel-streaming WebSocket protocol is required.');
                }
                return 'pixel-streaming';
            }
        };
    }

    authorizeSubscription(request: IPlayerSubscriptionAuthRequest): boolean {
        const incomingRequest = request.player.request;
        if (!incomingRequest) return false;
        const claims = this.requestClaims.get(incomingRequest);
        return !!claims && safeEqual(claims.streamerId, request.streamerId);
    }

    getLifecycleIdentity(request: IPlayerSubscriptionAuthRequest): PlayerLifecycleIdentity | undefined {
        const incomingRequest = request.player.request;
        if (!incomingRequest) return undefined;
        const claims = this.requestClaims.get(incomingRequest);
        if (!claims || !safeEqual(claims.streamerId, request.streamerId)) return undefined;
        return {
            sessionId: claims.sid,
            streamerId: claims.streamerId,
            connectionId: claims.jti
        };
    }

    private extractTicket(header: string | string[] | undefined): string {
        if (typeof header === 'string' && header.length > 12288) {
            throw new Error('Player WebSocket protocol header is too large.');
        }
        const protocols = (Array.isArray(header) ? header.join(',') : header || '')
            .split(',')
            .map((value) => value.trim());
        const authProtocol = protocols.find((value) => value.startsWith('ps-auth.'));
        if (!authProtocol) throw new Error('Player WebSocket ticket is missing.');
        return authProtocol.slice('ps-auth.'.length);
    }

    private verifyTicket(token: string): PlayerTicketClaims {
        if (token.length > 8192) throw new Error('Player WebSocket ticket is too large.');
        const parts = token.split('.');
        if (parts.length !== 3) throw new Error('Malformed player WebSocket ticket.');
        const header = parsePart<TicketHeader>(parts[0]);
        if (header.alg !== 'EdDSA' || header.typ !== 'JWT') {
            throw new Error('Unsupported player WebSocket ticket.');
        }
        const valid = crypto.verify(
            null,
            Buffer.from(`${parts[0]}.${parts[1]}`),
            this.publicKey,
            Buffer.from(parts[2], 'base64url')
        );
        if (!valid) throw new Error('Player WebSocket ticket signature is invalid.');
        const claims = parsePart<PlayerTicketClaims>(parts[1]);
        if (
            claims.type !== 'ws-ticket' ||
            !isString(claims.iss) ||
            !isString(claims.aud) ||
            !isString(claims.jti) ||
            !isString(claims.sid) ||
            !isString(claims.origin) ||
            !isString(claims.streamerId) ||
            !Number.isInteger(claims.iat) ||
            !Number.isInteger(claims.exp)
        ) {
            throw new Error('Player WebSocket ticket is incomplete.');
        }
        if (!safeEqual(claims.iss || '', this.issuer) || !safeEqual(claims.aud || '', this.audience)) {
            throw new Error('Player WebSocket ticket issuer or audience is invalid.');
        }
        const now = Math.floor(Date.now() / 1000);
        if (claims.exp <= now || claims.iat > now + 30) {
            throw new Error('Player WebSocket ticket is expired or incomplete.');
        }
        return claims;
    }

    private cleanupConsumedTickets(): void {
        const now = Math.floor(Date.now() / 1000);
        for (const [jti, expiresAt] of this.consumedTickets) {
            if (expiresAt <= now) this.consumedTickets.delete(jti);
        }
    }
}
