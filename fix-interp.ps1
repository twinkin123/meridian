$ErrorActionPreference = 'Stop'
Set-Location C:\Users\kingl\meridian
$f = 'src\http\routes\auth.ts'
$t = [IO.File]::ReadAllText($f)
$n = [regex]::Matches($t, '\\\$\{').Count
if ($n -ne 2) { throw "expected 2 escaped interpolations, found $n" }
$t2 = [regex]::Replace($t, '\\\$\{', '$${')
[IO.File]::WriteAllText($f, $t2, (New-Object Text.UTF8Encoding($false)))
if ($t2 -match '\\\$\{') { throw 'escaped interpolation still present' }
Write-Host 'ok  interpolation restored'
npx tsc --noEmit
if ($LASTEXITCODE -ne 0) { throw 'tsc failed' }
git add -A
git commit -m "auth: fix escaped interpolation in verify link"
git push
