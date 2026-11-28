# B-Trust qualified timestamps: a client in Python and in PHP

B-Trust (BORICA AD) is a qualified trust service provider under eIDAS. Its time-stamping authority answers
RFC 3161 requests at `http://tsa.b-trust.org`. Its tokens are **qualified electronic time stamps**: in the EU
they carry the legal presumption of the accuracy of the time and of the integrity of the data (eIDAS, Article 41).

Two clients that do exactly the same, with no dependencies beyond the language and the `openssl` command:

| File | Use |
| --- | --- |
| `server/pasport_server/btrust.py` | Python 3.9+. The backend uses it (`tsa.py`); it also runs on its own. |
| `tools/btrust/btrust_tsa.php` | PHP 8+. `require` it or run it. |

```bash
# one REAL qualified timestamp of a SHA-256 digest, saved as <digest>.tsr
python server/pasport_server/btrust.py 812627b18e3ea5f2465a073eacb1156690c8b4b7513626f36b1851e431a7c928
php tools/btrust/btrust_tsa.php       812627b18e3ea5f2465a073eacb1156690c8b4b7513626f36b1851e431a7c928

# offline check of a saved token: no request is sent
python server/pasport_server/btrust.py --verify token.tsr <digest>
php tools/btrust/btrust_tsa.php       --verify token.tsr <digest>
```

```python
from pasport_server import btrust
token = btrust.stamp(hashlib.sha256(data).hexdigest())   # {"der", "gen_time", "serial", "policy"}
btrust.verify(hashlib.sha256(data).hexdigest(), token["der"])
```

```php
require 'tools/btrust/btrust_tsa.php';
$token = btrust_stamp(hash('sha256', $data));            // ['der', 'gen_time', 'serial', 'policy']
btrust_verify(hash('sha256', $data), $token['der']);
```

## What a client sends and what it accepts

Only the 32-byte digest leaves the machine: a `TimeStampReq` with SHA-256, a nonce and `certReq`. A reply is
accepted only if all of this holds; otherwise the call fails and nothing is returned:

1. the status is "granted", and the reply carries the same digest and the same nonce;
2. the signature chains to **B-Trust Root Qualified CA** through **B-Trust Operational Qualified CA**
   (`server/tsa/btrust-root-qca.pem`, `server/tsa/btrust-oper-qca.pem`), checked by `openssl ts -verify`;
3. the policy is `0.4.0.2023.1.1`, the best-practices policy for time-stamps of ETSI EN 319 421.

The token carries only the authority's own certificate, so a verifier needs the operational CA as well as the
root. Both are in `server/tsa/` and, for the check in the browser, in `web/src/core/tsa_roots.ts`.

## Every request is real

This is a paid, qualified service. **Tests never call it**: they verify one saved token
(`server/tests/fixtures/btrust_kat_day_root.tsr`, the same token in `web/test/fixtures/`). In the backend it is
off unless `PSP_TSA_BTRUST=1`, and capped per day (`PSP_TSA_BTRUST_DAILY_MAX`, default 40); see D-13 in
`docs/decisions.md`.
