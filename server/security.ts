import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';

/**
 * Confinement helper that guarantees every workspace file path stays strictly
 * inside `baseDir` (blocking `../`, absolute escapes, and null bytes).
 */
export function resolveWorkspacePath(baseDir: string, relativePath: string): {
  absolutePath: string;
  normalizedRelPath: string;
} {
  if (typeof relativePath !== 'string' || !relativePath.trim()) {
    throw new Error('ERR_INVALID_PATH: File path must be a non-empty relative path.');
  }
  if (relativePath.includes('\0')) {
    throw new Error('ERR_INVALID_PATH: Null bytes are not permitted in file paths.');
  }

  const trimmed = relativePath.trim().replace(/^\/+/, '');
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, trimmed);

  if (resolvedTarget === resolvedBase || !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(
      `ERR_PATH_OUTSIDE_WORKSPACE: Path "${relativePath}" escapes the confined workspace root.`,
    );
  }

  const normalizedRelPath = path.relative(resolvedBase, resolvedTarget).split(path.sep).join('/');
  return {
    absolutePath: resolvedTarget,
    normalizedRelPath,
  };
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true;
  return false;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    return isPrivateIpv4(ip);
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // unique local
    if (lower.startsWith('fe80:')) return true; // link-local
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice('::ffff:'.length);
      if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
    }
    return false;
  }
  return true;
}

/**
 * Validates an external HTTP/HTTPS URL before server-side fetch to block
 * loopback, link-local metadata, private RFC1918 networks, and non-HTTP schemes.
 */
export async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`ERR_INVALID_URL: "${rawUrl}" is not a valid URL.`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`ERR_UNSUPPORTED_SCHEME: Only http:// and https:// URLs are allowed.`);
  }

  const hostname = parsed.hostname.toLowerCase();
  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    throw new Error(`ERR_BLOCKED_HOST: Host "${hostname}" is not permitted for outbound calls.`);
  }

  if (net.isIP(hostname)) {
    if (isPrivateIp(hostname)) {
      throw new Error(`ERR_BLOCKED_IP: Private or loopback IP "${hostname}" is not permitted.`);
    }
    return parsed;
  }

  const records = await dns.lookup(hostname, { all: true }).catch(() => []);
  if (records.length === 0) {
    throw new Error(`ERR_DNS_FAILED: Could not resolve hostname "${hostname}".`);
  }
  for (const record of records) {
    if (isPrivateIp(record.address)) {
      throw new Error(
        `ERR_BLOCKED_IP: Host "${hostname}" resolved to restricted address ${record.address}.`,
      );
    }
  }

  return parsed;
}

const SECRET_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Google API key', regex: /AIza[0-9A-Za-z_-]{20,}/ },
  { label: 'OpenAI / Stripe secret key', regex: /\b(?:sk|rk)_(?:live|test|proj)_[0-9A-Za-z]{16,}/ },
  { label: 'Generic sk- secret token', regex: /\bsk-[0-9A-Za-z]{20,}/ },
  { label: 'GitHub personal access token', regex: /\bgh[pousr]_[0-9A-Za-z]{20,}/ },
  { label: 'AWS access key ID', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

export function scanForSecrets(content: string): string[] {
  const hits: string[] = [];
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.regex.test(content)) {
      hits.push(pattern.label);
    }
  }
  return hits;
}

export function matchesProtectedPattern(relPath: string, patterns: string[]): string | null {
  const base = path.posix.basename(relPath);
  for (const pat of patterns) {
    const trimmed = pat.trim();
    if (!trimmed) continue;
    const escaped = trimmed.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    const regex = new RegExp(`^${escaped}$`, 'i');
    if (regex.test(relPath) || regex.test(base)) {
      return trimmed;
    }
  }
  return null;
}
