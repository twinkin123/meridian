$ErrorActionPreference = 'Stop'
Set-Location C:\Users\kingl\meridian

$A = 'src\http\routes\auth.ts'
$B = 'src\auth.ts'
$C = 'src\mail.ts'

function Edit($path, $pattern, $repl, $label) {
  $t = [IO.File]::ReadAllText($path)
  if (-not [regex]::IsMatch($t, $pattern)) { throw "ANCHOR MISSING: $label" }
  $t2 = [regex]::Replace($t, $pattern, $repl)
  [IO.File]::WriteAllText($path, $t2, (New-Object Text.UTF8Encoding($false)))
  Write-Host "ok  $label"
}

Edit $A 'referral_code, referred_by\)' 'referral_code, referred_by, email_verified_at)' 'insert columns'
Edit $A '\$3\) returning id, deposit_index' '$3, now()) returning id, deposit_index' 'insert values'
Edit $A '(?m)^\s*const vt = await createVerify\(row\.id\);\r?\n' '' 'drop createVerify call'
Edit $A '(?m)^\s*void sendVerifyMail\(email,.*\r?\n' '' 'drop sendVerifyMail call'
Edit $A "(?s)auth\.get\('/verify',.*?\r?\n\}\);\r?\n\r?\n" '' 'drop GET /verify'
Edit $A "(?s)auth\.post\('/verify/resend',.*?\r?\n\}\);\r?\n\r?\n" '' 'drop POST /verify/resend'
Edit $A '(?m)^\s*createVerify,\r?\n' '' 'drop createVerify import'
Edit $A '(?m)^\s*consumeVerify,\r?\n' '' 'drop consumeVerify import'
Edit $A "(?m)^import \{ sendResetMail, sendWelcomeMail, sendVerifyMail \} from '\.\./\.\./mail\.js';" "import { sendResetMail } from '../../mail.js';" 'trim mail import'
Edit $A "(?m)^import \{ env \} from '\.\./\.\./env\.js';\r?\n" '' 'drop env import'
Edit $B '(?s)export async function createVerify.*\z' '' 'drop createVerify + consumeVerify'
Edit $C '(?s)export async function sendWelcomeMail.*\z' '' 'drop welcome + verify mail'

$ra = [IO.File]::ReadAllText($A)
foreach ($p in 'createVerify','consumeVerify','sendVerifyMail','sendWelcomeMail',"auth.get('/verify'",'/verify/resend','env.publicBaseUrl') {
  if ($ra -match [regex]::Escape($p)) { throw "STILL PRESENT in auth.ts: $p" }
}
if ($ra -notmatch 'email_verified_at,?\)?') { throw 'email_verified_at not added to insert' }
$rb = [IO.File]::ReadAllText($B)
if ($rb -match 'createVerify|consumeVerify') { throw 'auth.ts still has verify helpers' }
$rc = [IO.File]::ReadAllText($C)
if ($rc -match 'sendVerifyMail|sendWelcomeMail') { throw 'mail.ts still has verify mailers' }
if ($rc -notmatch 'sendResetMail') { throw 'mail.ts lost sendResetMail' }

Write-Host "`nall assertions passed" -ForegroundColor Green

npx tsc --noEmit
if ($LASTEXITCODE -ne 0) { throw 'tsc failed' }

git add -A
git status --short
git commit -m "auth: drop email verification, confirm address on signup"
git push
