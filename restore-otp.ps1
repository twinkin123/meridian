$ErrorActionPreference = 'Stop'
Set-Location C:\Users\kingl\meridian

git revert --no-edit de52f61
if ($LASTEXITCODE -ne 0) { throw 'revert failed' }

$f = 'src\http\routes\auth.ts'
$t = [IO.File]::ReadAllText($f)
$pat = '(?m)^  const vt = await createVerify\(row\.id\);\r?\n  void sendVerifyMail\(email,.*\r?\n'
if (-not [regex]::IsMatch($t, $pat)) { throw 'ANCHOR MISSING: verify call' }
$repl = "  try {`r`n    const vt = await createVerify(row.id);`r`n    void sendVerifyMail(email, ``\`${env.publicBaseUrl || 'https://www.quvio.io'}/auth/verify?token=\`${vt}``);`r`n  } catch { /* signup must not fail on verification */ }`r`n"
$t2 = [regex]::Replace($t, $pat, $repl)
[IO.File]::WriteAllText($f, $t2, (New-Object Text.UTF8Encoding($false)))

if ($t2 -notmatch 'signup must not fail on verification') { throw 'hardening not applied' }
Write-Host 'ok  verify call hardened'

npx tsc --noEmit
if ($LASTEXITCODE -ne 0) { throw 'tsc failed' }

git add -A
git status --short
git commit -m "auth: restore email verification behind a non-fatal guard"
git push
