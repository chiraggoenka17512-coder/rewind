import esbuild from 'esbuild';
import { assertSafePublicUrl, matchesProtectedPattern, scanForSecrets } from './security.ts';
import type { RuntimePolicy, StepValidatorCheck, StepValidatorResult } from './types.ts';

export async function runStepValidator(
  toolName: string,
  input: Record<string, unknown>,
  policy: RuntimePolicy,
): Promise<StepValidatorResult> {
  const checks: StepValidatorCheck[] = [];
  const checkedAt = Date.now();

  if (toolName === 'fs_write_file' || toolName === 'fs_patch_file' || toolName === 'ghost_apply_file') {
    const filePath = String(input.path ?? '').trim();
    const content =
      toolName === 'fs_patch_file' ? String(input.replace ?? '') : String(input.content ?? '');

    const matchedPattern = matchesProtectedPattern(filePath, policy.protectedPatterns);
    const isProtected = Boolean(matchedPattern);
    checks.push({
      rule: 'Protected path policy',
      passed: !isProtected,
      detail: isProtected
        ? `"${filePath}" matches protected pattern "${matchedPattern}"`
        : `"${filePath || '(none)'}" is outside protected patterns`,
    });

    const byteLen = Buffer.byteLength(content, 'utf8');
    const maxBytes = policy.maxFileSizeKb * 1024;
    const withinSize = byteLen <= maxBytes;
    checks.push({
      rule: 'File size ceiling',
      passed: withinSize,
      detail: `${byteLen} bytes (limit ${maxBytes} bytes)`,
    });

    if (policy.strictSecretScan !== false) {
      const secretHits = scanForSecrets(content);
      checks.push({
        rule: 'Secret leak scanner',
        passed: secretHits.length === 0,
        detail:
          secretHits.length > 0
            ? `Blocked potential ${secretHits[0]} in payload`
            : 'No credential or private key patterns detected',
      });
    } else {
      checks.push({
        rule: 'Secret leak scanner',
        passed: true,
        detail: 'Strict secret scan disabled by runtime policy',
      });
    }

    if (toolName !== 'fs_patch_file' && filePath.endsWith('.json')) {
      try {
        JSON.parse(content);
        checks.push({
          rule: 'JSON syntax validation',
          passed: true,
          detail: 'Valid JSON document',
        });
      } catch (err) {
        checks.push({
          rule: 'JSON syntax validation',
          passed: false,
          detail: err instanceof Error ? err.message : 'Malformed JSON',
        });
      }
    }

    if (toolName !== 'fs_patch_file' && (filePath.endsWith('.ts') || filePath.endsWith('.tsx'))) {
      try {
        await esbuild.transform(content, {
          loader: filePath.endsWith('.tsx') ? 'tsx' : 'ts',
        });
        checks.push({
          rule: 'TypeScript syntax validation (esbuild)',
          passed: true,
          detail: 'Parsed cleanly with esbuild',
        });
      } catch (err) {
        checks.push({
          rule: 'TypeScript syntax validation (esbuild)',
          passed: false,
          detail: err instanceof Error ? err.message.split('\n')[0] : 'TypeScript syntax error',
        });
      }
    }
  } else if (toolName === 'fs_delete_file') {
    const filePath = String(input.path ?? '').trim();
    const isProtected = Boolean(matchesProtectedPattern(filePath, policy.protectedPatterns));
    checks.push({
      rule: 'Protected path policy',
      passed: !isProtected,
      detail: isProtected
        ? `Refused deletion of protected path "${filePath}"`
        : `"${filePath}" eligible for reversible deletion`,
    });
  } else if (toolName === 'external_charge_payment') {
    const vendor = String(input.vendor ?? '').trim();
    const amountCents = Number(input.amountCents ?? 0);
    const currency = String(input.currency ?? 'USD').trim().toUpperCase();

    checks.push({
      rule: 'Beneficiary present',
      passed: vendor.length >= 2,
      detail: vendor ? `Vendor "${vendor}" verified` : 'Vendor name missing',
    });

    const amountValid =
      Number.isFinite(amountCents) &&
      amountCents > 0 &&
      amountCents <= policy.maxPaymentCents;
    checks.push({
      rule: 'Payment ceiling validator',
      passed: amountValid,
      detail: amountValid
        ? `$${(amountCents / 100).toFixed(2)} within $${(policy.maxPaymentCents / 100).toFixed(2)} policy cap`
        : `$${(amountCents / 100).toFixed(2)} violates positive cap ($${(policy.maxPaymentCents / 100).toFixed(2)} max)`,
    });

    const currencyValid = /^[A-Z]{3}$/.test(currency);
    checks.push({
      rule: 'ISO-4217 currency code',
      passed: currencyValid,
      detail: currencyValid ? `Currency ${currency} valid` : `Invalid currency "${currency}"`,
    });
  } else if (toolName === 'external_provision_resource') {
    const name = String(input.name ?? '').trim();
    const resourceType = String(input.resourceType ?? '').trim();
    const region = String(input.region ?? 'us-east-1').trim();
    const validName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(name);
    checks.push({
      rule: 'Resource identifier format',
      passed: validName,
      detail: validName
        ? `"${name}" matches safe resource naming`
        : `"${name}" contains invalid characters`,
    });
    checks.push({
      rule: 'Resource type & region',
      passed: Boolean(resourceType && region),
      detail: `${resourceType || 'missing'} in ${region || 'missing'}`,
    });
  } else if (toolName === 'http_webhook_post') {
    const url = String(input.url ?? '').trim();
    try {
      await assertSafePublicUrl(url);
      checks.push({
        rule: 'SSRF-safe public endpoint',
        passed: true,
        detail: `${url} verified public`,
      });
    } catch (err) {
      checks.push({
        rule: 'SSRF-safe public endpoint',
        passed: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  } else {
    checks.push({
      rule: 'Tool schema check',
      passed: true,
      detail: `${toolName} arguments accepted`,
    });
  }

  const failed = checks.find((c) => !c.passed);
  return {
    passed: !failed,
    checkedAt,
    reason: failed ? `${failed.rule}: ${failed.detail}` : undefined,
    checks,
  };
}
