// Copyright Epic Games, Inc. All Rights Reserved.

import crypto from 'crypto';

const KEY_LENGTH = 64;

export function hashPassword(password: string): string {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(password, salt, KEY_LENGTH).toString('hex');
    return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
    const [scheme, salt, hash] = storedHash.split('$');
    if (scheme !== 'scrypt' || !salt || !hash) {
        return false;
    }

    const incoming = crypto.scryptSync(password, salt, KEY_LENGTH);
    const expected = Buffer.from(hash, 'hex');
    return expected.length === incoming.length && crypto.timingSafeEqual(expected, incoming);
}

export function hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
}
