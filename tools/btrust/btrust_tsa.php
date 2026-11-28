<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
/**
 * Qualified RFC 3161 timestamps from B-Trust (BORICA AD), a qualified trust service provider under eIDAS.
 *
 * The same client as server/pasport_server/btrust.py, in PHP: no dependencies beyond PHP 8 and the `openssl`
 * command (the curl extension is used when present).
 *
 *   php tools/btrust/btrust_tsa.php <sha256 hex>                    one REAL timestamp, written to <hex>.tsr
 *   php tools/btrust/btrust_tsa.php --verify token.tsr <sha256 hex>  offline check of a saved token
 *
 * In your own code:
 *   require 'btrust_tsa.php';
 *   $token = btrust_stamp(hash('sha256', $data));   // ['der' => ..., 'gen_time' => ..., 'serial' => ..., 'policy' => ...]
 *   btrust_verify(hash('sha256', $data), $token['der']);
 *
 * Only the 32-byte digest leaves this machine. A token is accepted only if all of this holds (fail closed):
 *   - the reply is "granted" and carries the digest and the nonce that were sent;
 *   - its signature chains to "B-Trust Root Qualified CA" through "B-Trust Operational Qualified CA"
 *     (server/tsa/btrust-root-qca.pem, btrust-oper-qca.pem), checked by `openssl ts -verify`;
 *   - its policy is 0.4.0.2023.1.1, the ETSI EN 319 421 best-practices policy for time-stamps.
 *
 * Every request is a real qualified timestamp of a paid service: do not call it from tests.
 */
declare(strict_types=1);

const BTRUST_URL = 'http://tsa.b-trust.org';
const BTRUST_POLICY = '0.4.0.2023.1.1';
const BTRUST_ROOT = __DIR__ . '/../../server/tsa/btrust-root-qca.pem';
const BTRUST_INTERMEDIATE = __DIR__ . '/../../server/tsa/btrust-oper-qca.pem';
const BTRUST_TIMEOUT_S = 15;
const BTRUST_MAX_REPLY = 1048576;

final class BtrustError extends RuntimeException
{
}

/** Runs `openssl ts ...` and returns its standard output; throws on a non-zero exit. */
function btrust_openssl(array $args): string
{
    $command = 'openssl ts ' . implode(' ', array_map('escapeshellarg', $args));
    $process = proc_open($command, [1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    if (!is_resource($process)) {
        throw new BtrustError('openssl could not be started');
    }
    $out = stream_get_contents($pipes[1]);
    $err = stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    if (proc_close($process) !== 0) {
        throw new BtrustError('openssl ts ' . $args[0] . ' failed: ' . substr(trim((string) $err), 0, 300));
    }
    return (string) $out;
}

function btrust_post(string $url, string $query): string
{
    $headers = ['Content-Type: application/timestamp-query', 'Accept: application/timestamp-reply'];
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_POST => true, CURLOPT_POSTFIELDS => $query, CURLOPT_HTTPHEADER => $headers,
            CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 10, CURLOPT_TIMEOUT => BTRUST_TIMEOUT_S,
            CURLOPT_FOLLOWLOCATION => false,
        ]);
        $reply = curl_exec($ch);
        $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        $error = curl_error($ch);
        curl_close($ch);
        if ($reply === false || $status !== 200) {
            throw new BtrustError($status ? "HTTP $status" : "no answer: $error");
        }
        return (string) $reply;
    }
    $context = stream_context_create(['http' => [
        'method' => 'POST', 'header' => implode("\r\n", $headers), 'content' => $query,
        'timeout' => BTRUST_TIMEOUT_S, 'follow_location' => 0, 'ignore_errors' => true,
    ]]);
    $reply = @file_get_contents($url, false, $context, 0, BTRUST_MAX_REPLY + 1);
    $status = isset($http_response_header[0]) && preg_match('/\s(\d{3})\s/', $http_response_header[0], $m) ? (int) $m[1] : 0;
    if ($reply === false || $status !== 200) {
        throw new BtrustError($status ? "HTTP $status" : 'no answer');
    }
    return $reply;
}

/** ['gen_time' => unix seconds, 'serial' => hex, 'policy' => OID] from `openssl ts -reply -text`. */
function btrust_describe(string $replyPath): array
{
    $text = btrust_openssl(['-reply', '-in', $replyPath, '-text']);
    if (!preg_match('/Policy OID:\s*(\S+)/', $text, $policy)
        || !preg_match('/Serial number:\s*(\S+)/', $text, $serial)
        || !preg_match('/Time stamp:\s*(\w{3})\s+(\d+)\s+(\d\d):(\d\d):(\d\d)(?:\.\d+)?\s+(\d{4})\s+GMT/', $text, $t)) {
        throw new BtrustError('the reply has no policy, serial number or time');
    }
    $month = array_search($t[1], ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], true);
    if ($month === false) {
        throw new BtrustError('the reply has an unreadable time');
    }
    $genTime = gmmktime((int) $t[3], (int) $t[4], (int) $t[5], $month + 1, (int) $t[2], (int) $t[6]);
    return ['gen_time' => $genTime, 'serial' => preg_replace('/^0x/', '', strtolower($serial[1])), 'policy' => $policy[1]];
}

/** Status, imprint, nonce (with -queryfile), signature, chain and policy. */
function btrust_check(string $reply, array $how, string $root, string $intermediate): array
{
    if ($reply === '' || strlen($reply) > BTRUST_MAX_REPLY) {
        throw new BtrustError('empty or oversized reply');
    }
    if (!is_file($root) || !is_file($intermediate)) {
        throw new BtrustError('the B-Trust CA certificates are missing');
    }
    $path = tempnam(sys_get_temp_dir(), 'btrust-tsr-');
    if ($path === false || file_put_contents($path, $reply) === false) {
        throw new BtrustError('no temporary file');
    }
    try {
        $out = btrust_openssl(array_merge(['-verify', '-in', $path], $how, ['-CAfile', $root, '-untrusted', $intermediate]));
        if (!str_contains($out, 'Verification: OK')) {
            throw new BtrustError('the token did not verify');
        }
        $info = btrust_describe($path);
    } finally {
        @unlink($path);
    }
    if ($info['policy'] !== BTRUST_POLICY) {
        throw new BtrustError("policy {$info['policy']} is not the qualified time-stamp policy " . BTRUST_POLICY);
    }
    return ['der' => $reply] + $info;
}

function btrust_digest(string $digestHex): string
{
    if (!preg_match('/^[0-9a-f]{64}$/D', $digestHex)) {
        throw new BtrustError('the digest is 64 lower-case hex characters (SHA-256)');
    }
    return $digestHex;
}

/** Offline: ['der', 'gen_time', 'serial', 'policy'] if $reply is a valid B-Trust qualified timestamp of the digest. */
function btrust_verify(string $digestHex, string $reply, string $root = BTRUST_ROOT, string $intermediate = BTRUST_INTERMEDIATE): array
{
    return btrust_check($reply, ['-digest', btrust_digest($digestHex)], $root, $intermediate);
}

/**
 * One real qualified timestamp of a SHA-256 digest.
 *
 * @param callable(string, string): string|null $post replaces the HTTP request (tests)
 * @return array{der: string, gen_time: int, serial: string, policy: string}
 */
function btrust_stamp(string $digestHex, string $url = BTRUST_URL, string $root = BTRUST_ROOT,
    string $intermediate = BTRUST_INTERMEDIATE, ?callable $post = null): array
{
    btrust_digest($digestHex);
    $queryPath = tempnam(sys_get_temp_dir(), 'btrust-tsq-');
    if ($queryPath === false) {
        throw new BtrustError('no temporary file');
    }
    try {
        btrust_openssl(['-query', '-digest', $digestHex, '-sha256', '-cert', '-out', $queryPath]); // with a nonce
        $reply = ($post ?? 'btrust_post')($url, (string) file_get_contents($queryPath));
        return btrust_check($reply, ['-queryfile', $queryPath], $root, $intermediate);
    } finally {
        @unlink($queryPath);
    }
}

if (PHP_SAPI === 'cli' && isset($argv[0]) && realpath($argv[0]) === __FILE__) {
    $args = array_slice($argv, 1);
    try {
        if (count($args) === 3 && $args[0] === '--verify') {
            $bytes = @file_get_contents($args[1]);
            if ($bytes === false) {
                throw new BtrustError("cannot read {$args[1]}");
            }
            $info = btrust_verify(strtolower($args[2]), $bytes);
        } elseif (count($args) === 1 && $args[0][0] !== '-') {
            $digest = strtolower($args[0]);
            $info = btrust_stamp($digest);
            file_put_contents("$digest.tsr", $info['der']);
            echo "saved $digest.tsr (" . strlen($info['der']) . " bytes)\n";
        } else {
            fwrite(STDERR, "usage: php btrust_tsa.php <sha256 hex> | --verify token.tsr <sha256 hex>\n");
            exit(2);
        }
    } catch (BtrustError $e) {
        fwrite(STDERR, 'error: ' . $e->getMessage() . "\n");
        exit(1);
    }
    echo 'OK  B-Trust qualified timestamp  time ' . gmdate('Y-m-d H:i:s', $info['gen_time']) . " UTC  serial {$info['serial']}  policy {$info['policy']}\n";
}
