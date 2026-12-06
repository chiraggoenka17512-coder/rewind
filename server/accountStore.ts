import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeTenantId } from './config.ts';

export interface AccountUser {
  id: string;
  name: string;
  email: string;
  tenantId: string;
  plan: string;
  mcpTokenPrefix: string;
  createdAt: number;
}

interface StoredUserRecord extends AccountUser {
  passwordHash: string;
  mcpTokenHash: string;
  mcpTokenEncrypted: string;
}

interface StoredSessionRecord {
  sessionHash: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
}

interface AccountStoreDisk {
  users: StoredUserRecord[];
  sessions: StoredSessionRecord[];
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function safeTimingEqualHex(hexA: string, hexB: string): boolean {
  if (!hexA || !hexB || hexA.length !== hexB.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(hexA, 'hex'), Buffer.from(hexB, 'hex'));
  } catch {
    return false;
  }
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function encryptToken(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

function decryptToken(payload: string, key: Buffer): string | null {
  const parts = payload.split(':');
  if (parts.length !== 3) return null;
  const [ivHex, tagHex, dataHex] = parts;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(ivHex, 'hex'),
    );
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataHex, 'hex')),
      decipher.final(),
    ]);
    return plain.toString('utf8');
  } catch {
    return null;
  }
}

export class AccountStore {
  private readonly dataFile: string;
  private readonly keyFile: string;
  private readonly encryptionKey: Buffer;
  private state: AccountStoreDisk;

  constructor(
    dataDir = process.env.VERCEL
      ? path.join(os.tmpdir(), 'rewind-data')
      : path.resolve(process.cwd(), process.env.REWIND_DATA_DIR || 'rewind-data'),
  ) {
    const resolvedDir = path.resolve(dataDir);
    this.dataFile = path.join(resolvedDir, 'account-state.json');
    this.keyFile = path.join(resolvedDir, '.token-key');
    fs.mkdirSync(resolvedDir, { recursive: true });
    this.encryptionKey = this.loadOrCreateEncryptionKey();
    this.state = this.load();
  }

  private loadOrCreateEncryptionKey(): Buffer {
    const envSecret = process.env.REWIND_TOKEN_SECRET?.trim();
    if (envSecret) {
      return crypto.createHash('sha256').update(envSecret, 'utf8').digest();
    }
    try {
      if (fs.existsSync(this.keyFile)) {
        const hex = fs.readFileSync(this.keyFile, 'utf8').trim();
        if (/^[a-f0-9]{64}$/i.test(hex)) {
          return Buffer.from(hex, 'hex');
        }
      }
      const generated = crypto.randomBytes(32);
      fs.writeFileSync(this.keyFile, generated.toString('hex'), { encoding: 'utf8', mode: 0o600 });
      return generated;
    } catch {
      return crypto.randomBytes(32);
    }
  }

  private load(): AccountStoreDisk {
    try {
      if (fs.existsSync(this.dataFile)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.dataFile, 'utf8'),
        ) as Partial<AccountStoreDisk>;
        const users = Array.isArray(parsed.users)
          ? parsed.users.filter(
              (u): u is StoredUserRecord =>
                Boolean(
                  u &&
                    typeof u.id === 'string' &&
                    typeof u.email === 'string' &&
                    typeof u.passwordHash === 'string' &&
                    typeof u.tenantId === 'string',
                ),
            )
          : [];
        const now = Date.now();
        const sessions = Array.isArray(parsed.sessions)
          ? parsed.sessions.filter(
              (s): s is StoredSessionRecord =>
                Boolean(
                  s &&
                    typeof s.sessionHash === 'string' &&
                    typeof s.userId === 'string' &&
                    typeof s.expiresAt === 'number' &&
                    s.expiresAt > now,
                ),
            )
          : [];
        return { users, sessions };
      }
    } catch {
      // Fall back to empty state on corrupt disk file
    }
    const empty: AccountStoreDisk = { users: [], sessions: [] };
    this.save(empty);
    return empty;
  }

  private save(nextState: AccountStoreDisk = this.state): void {
    try {
      fs.mkdirSync(path.dirname(this.dataFile), { recursive: true });
      const tmpPath = `${this.dataFile}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(nextState, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.dataFile);
    } catch {
      // Non-fatal in read-only environments
    }
  }

  private toPublicUser(u: StoredUserRecord | undefined): AccountUser | null {
    if (!u) return null;
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      tenantId: u.tenantId,
      plan: u.plan,
      mcpTokenPrefix: u.mcpTokenPrefix,
      createdAt: u.createdAt,
    };
  }

  private mintMcpToken(): {
    rawToken: string;
    tokenHash: string;
    tokenEncrypted: string;
    prefix: string;
  } {
    const rawToken = `rw_mcp_${crypto.randomBytes(24).toString('hex')}`;
    return {
      rawToken,
      tokenHash: sha256Hex(rawToken),
      tokenEncrypted: encryptToken(rawToken, this.encryptionKey),
      prefix: `${rawToken.slice(0, 14)}…`,
    };
  }

  private createSessionForUser(userId: string): string {
    const now = Date.now();
    this.state.sessions = this.state.sessions.filter((s) => s.expiresAt > now);
    const rawSessionToken = crypto.randomBytes(32).toString('hex');
    this.state.sessions.push({
      sessionHash: sha256Hex(rawSessionToken),
      userId,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
    });
    return rawSessionToken;
  }

  hasAnyUsers(): boolean {
    return this.state.users.length > 0;
  }

  getSession(rawSessionToken?: string | null): {
    user: AccountUser | null;
    mcpToken: string | null;
  } {
    const clean = (rawSessionToken ?? '').trim();
    if (!clean) {
      return { user: null, mcpToken: null };
    }
    const targetHash = sha256Hex(clean);
    const now = Date.now();
    const session = this.state.sessions.find(
      (s) => s.expiresAt > now && safeTimingEqualHex(s.sessionHash, targetHash),
    );
    if (!session) {
      return { user: null, mcpToken: null };
    }
    const user = this.state.users.find((u) => u.id === session.userId);
    if (!user) {
      return { user: null, mcpToken: null };
    }
    let mcpToken = decryptToken(user.mcpTokenEncrypted, this.encryptionKey);
    if (!mcpToken) {
      const minted = this.mintMcpToken();
      user.mcpTokenHash = minted.tokenHash;
      user.mcpTokenEncrypted = minted.tokenEncrypted;
      user.mcpTokenPrefix = minted.prefix;
      mcpToken = minted.rawToken;
      this.save();
    }
    return {
      user: this.toPublicUser(user),
      mcpToken,
    };
  }

  signUpEmail(
    nameRaw: string,
    emailRaw: string,
    password: string,
  ): { user: AccountUser; mcpToken: string; sessionToken: string } {
    const name = nameRaw.trim() || 'Developer';
    const email = emailRaw.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Enter a valid email address.');
    }
    if (!password || password.length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    if (this.state.users.some((u) => u.email === email)) {
      throw new Error('Account already exists. Sign in instead.');
    }

    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const tenantId = sanitizeTenantId(id);
    const minted = this.mintMcpToken();

    const record: StoredUserRecord = {
      id,
      name,
      email,
      tenantId,
      plan: 'Developer',
      mcpTokenPrefix: minted.prefix,
      createdAt: Date.now(),
      passwordHash: hashPassword(password),
      mcpTokenHash: minted.tokenHash,
      mcpTokenEncrypted: minted.tokenEncrypted,
    };
    this.state.users.push(record);
    const sessionToken = this.createSessionForUser(record.id);
    this.save();

    return {
      user: this.toPublicUser(record)!,
      mcpToken: minted.rawToken,
      sessionToken,
    };
  }

  signInEmail(
    emailRaw: string,
    password: string,
  ): { user: AccountUser; mcpToken: string; sessionToken: string } {
    const email = emailRaw.trim().toLowerCase();
    if (!email || !email.includes('@')) {
      throw new Error('Enter a valid email address.');
    }
    if (!password) {
      throw new Error('Password is required.');
    }

    const existing = this.state.users.find((u) => u.email === email);
    if (!existing || !verifyPassword(password, existing.passwordHash)) {
      throw new Error('Invalid email or password.');
    }

    let mcpToken = decryptToken(existing.mcpTokenEncrypted, this.encryptionKey);
    if (!mcpToken) {
      const minted = this.mintMcpToken();
      existing.mcpTokenHash = minted.tokenHash;
      existing.mcpTokenEncrypted = minted.tokenEncrypted;
      existing.mcpTokenPrefix = minted.prefix;
      mcpToken = minted.rawToken;
    }

    const sessionToken = this.createSessionForUser(existing.id);
    this.save();

    return {
      user: this.toPublicUser(existing)!,
      mcpToken,
      sessionToken,
    };
  }

  signOut(rawSessionToken?: string | null): { user: null; mcpToken: null } {
    const clean = (rawSessionToken ?? '').trim();
    if (clean) {
      const targetHash = sha256Hex(clean);
      this.state.sessions = this.state.sessions.filter(
        (s) => !safeTimingEqualHex(s.sessionHash, targetHash),
      );
      this.save();
    }
    return { user: null, mcpToken: null };
  }

  rotateMcpToken(rawSessionToken?: string | null): {
    user: AccountUser;
    mcpToken: string;
  } {
    const session = this.getSession(rawSessionToken);
    if (!session.user) {
      throw new Error('Authentication required to rotate MCP token.');
    }
    const record = this.state.users.find((u) => u.id === session.user!.id);
    if (!record) {
      throw new Error('User record not found.');
    }
    const minted = this.mintMcpToken();
    record.mcpTokenHash = minted.tokenHash;
    record.mcpTokenEncrypted = minted.tokenEncrypted;
    record.mcpTokenPrefix = minted.prefix;
    this.save();
    return {
      user: this.toPublicUser(record)!,
      mcpToken: minted.rawToken,
    };
  }

  resolveMcpBearerToken(rawBearer: string): AccountUser | null {
    const clean = rawBearer.trim();
    if (!clean) return null;
    const candidateHash = sha256Hex(clean);
    const matched = this.state.users.find((u) =>
      safeTimingEqualHex(u.mcpTokenHash, candidateHash),
    );
    return this.toPublicUser(matched);
  }
}
