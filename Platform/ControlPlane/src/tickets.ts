// Copyright Epic Games, Inc. All Rights Reserved.

import crypto, { KeyObject } from 'crypto';
import fs from 'fs';

interface TicketHeader {
    alg: 'EdDSA';
    typ: 'JWT';
}

export interface TicketClaims {
    iss: string;
    aud: string;
    type: 'embed-grant' | 'embed-access' | 'ws-ticket';
    iat: number;
    exp: number;
    jti: string;
    sid: string;
    sub: string;
    tenant: string;
    parentOrigin: string;
    origin: string;
    capabilities: string[];
    schemaVersion: string;
    streamerId?: string;
}

export class TicketError extends Error {}

function encodeJson(value: unknown): string {
    return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function parsePart<T>(value: string): T {
    try {
        return JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as T;
    } catch {
        throw new TicketError('Malformed ticket.');
    }
}

function isStringArray(value: unknown): value is string[] {
    return Array.isArray(value) && value.length <= 64 && value.every((item) => typeof item === 'string');
}

function safeEqual(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export class TicketService {
    private readonly privateKey: KeyObject;
    private readonly publicKey: KeyObject;

    constructor(
        privateKeyPath: string,
        private readonly issuer: string,
        private readonly audience: string
    ) {
        this.privateKey = crypto.createPrivateKey(fs.readFileSync(privateKeyPath));
        if (this.privateKey.asymmetricKeyType !== 'ed25519') {
            throw new Error('CONTROL_TICKET_PRIVATE_KEY_PATH must contain an Ed25519 private key.');
        }
        this.publicKey = crypto.createPublicKey(this.privateKey);
    }

    sign(
        type: TicketClaims['type'],
        ttlMs: number,
        claims: Omit<TicketClaims, 'iss' | 'aud' | 'type' | 'iat' | 'exp' | 'jti'> & {
            jti?: string;
        }
    ): { token: string; claims: TicketClaims } {
        const now = Math.floor(Date.now() / 1000);
        const payload: TicketClaims = {
            ...claims,
            iss: this.issuer,
            aud: this.audience,
            type,
            iat: now,
            exp: now + Math.max(1, Math.floor(ttlMs / 1000)),
            jti: claims.jti || crypto.randomUUID()
        };
        const header: TicketHeader = { alg: 'EdDSA', typ: 'JWT' };
        const signingInput = `${encodeJson(header)}.${encodeJson(payload)}`;
        const signature = crypto.sign(null, Buffer.from(signingInput), this.privateKey).toString('base64url');
        return { token: `${signingInput}.${signature}`, claims: payload };
    }

    verify(token: string, expectedType: TicketClaims['type']): TicketClaims {
        if (token.length > 8192) throw new TicketError('Ticket is too large.');
        const parts = token.split('.');
        if (parts.length !== 3) throw new TicketError('Malformed ticket.');
        const header = parsePart<TicketHeader>(parts[0]);
        if (header.alg !== 'EdDSA' || header.typ !== 'JWT') {
            throw new TicketError('Unsupported ticket algorithm.');
        }
        const valid = crypto.verify(
            null,
            Buffer.from(`${parts[0]}.${parts[1]}`),
            this.publicKey,
            Buffer.from(parts[2], 'base64url')
        );
        if (!valid) throw new TicketError('Ticket signature is invalid.');
        const claims = parsePart<TicketClaims>(parts[1]);
        if (
            typeof claims.iss !== 'string' ||
            typeof claims.aud !== 'string' ||
            typeof claims.jti !== 'string' ||
            typeof claims.sid !== 'string' ||
            typeof claims.sub !== 'string' ||
            typeof claims.tenant !== 'string' ||
            typeof claims.parentOrigin !== 'string' ||
            typeof claims.origin !== 'string' ||
            typeof claims.schemaVersion !== 'string' ||
            !isStringArray(claims.capabilities) ||
            !Number.isInteger(claims.iat) ||
            !Number.isInteger(claims.exp)
        ) {
            throw new TicketError('Ticket claims are invalid.');
        }
        if (!safeEqual(claims.iss || '', this.issuer) || !safeEqual(claims.aud || '', this.audience)) {
            throw new TicketError('Ticket issuer or audience is invalid.');
        }
        if (claims.type !== expectedType || !claims.jti || !claims.sid || !claims.sub) {
            throw new TicketError('Ticket claims are invalid.');
        }
        const now = Math.floor(Date.now() / 1000);
        if (claims.exp <= now || claims.iat > now + 30) {
            throw new TicketError('Ticket has expired or is not active.');
        }
        return claims;
    }
}

export function bearerToken(header: string | undefined): string | undefined {
    const match = /^Bearer\s+(.+)$/i.exec(header || '');
    return match?.[1];
}
