param(
  [Parameter(Mandatory=$true)][ValidateSet('standard','perfume')][string]$Edition,
  [Parameter(Mandatory=$true)][string]$PreviousSetupPath,
  [Parameter(Mandatory=$true)][string]$CandidateSetupPath,
  [Parameter(Mandatory=$true)][string]$EvidencePath
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Refusing installer test outside a disposable hosted Windows runner' }
$pkg = Get-Content -LiteralPath package.json -Raw | ConvertFrom-Json
if ($Edition -eq 'standard') {
  $repo='lami216/offline-conta'; $baselineVersion='0.1.41'; $expectedVersion='0.1.42'; $priorHash='6BFFA55515EB8E3C41A403961551034635E232B944DD2F4B7DC7EE39165331D9'
  $profileName='الكرنه'; $exeName='الكرنه.exe'; $databaseName='alkarna.sqlite'; $guid=$null; $name='alkarna-desktop'; $appId='mr.alkarna.desktop'
} else {
  # Exact verified 0.1.44 installer: run 51183004380 / build 583, both in-place upgrade passes successful.
  $repo='lami216/contaparfume'; $baselineVersion='0.1.44'; $expectedVersion='0.1.45'; $priorHash='751F845012C46FDE52F96C44DD3D1561D918726C3B49786B47F73A73F70B8C6C'
  $profileName='AlKarna-Perfume'; $exeName='AlKarnaPerfume.exe'; $databaseName='alkarna-perfume.sqlite'; $guid='f49df4d4-747b-4ed4-b7d4-3cb1635b6485'; $name='alkarna-perfume-desktop'; $appId='mr.alkarna.perfume.desktop'
}
if ($env:GITHUB_REPOSITORY -ne $repo -or $pkg.name -ne $name -or $pkg.version -ne $expectedVersion -or $pkg.build.appId -ne $appId) { throw 'Repository or expected release identity drifted' }
if ($guid -and $pkg.build.nsis.guid -ne $guid) { throw 'Perfume NSIS GUID changed' }
$previous=(Resolve-Path -LiteralPath $PreviousSetupPath).Path; $setup=(Resolve-Path -LiteralPath $CandidateSetupPath).Path
if ((Get-FileHash -LiteralPath $previous -Algorithm SHA256).Hash -ne $priorHash) { throw 'Wrong original installer bytes' }
$hashFile = "$previous.sha256"
if (!(Test-Path -LiteralPath $hashFile -PathType Leaf) -or ((Get-Content -LiteralPath $hashFile -Raw).Trim().Split(' ')[0].ToUpperInvariant()) -ne $priorHash) { throw 'Original artifact checksum manifest mismatch' }
$candidateHash=(Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
if ($candidateHash -eq $priorHash -or (Get-Item -LiteralPath $setup).Length -le 1MB) { throw 'Candidate is unchanged or truncated' }
$programs = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs'))
$dataRoot = Join-Path $env:APPDATA $profileName
# Verified 0.1.44 run 51183004380 preserved
# Programs\AlKarnaPerfume, not package-name Programs\alkarna-perfume-desktop.
$defaultTarget = if($Edition -eq 'perfume'){Join-Path $programs 'AlKarnaPerfume'}else{Join-Path $programs $name}
$displayName = $pkg.build.productName
function Get-Registrations {
  $key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
  # A genuinely fresh hosted runner may have no per-user uninstall registry root.
  # Before install this means zero registrations; after install exact count/version/GUID still required.
  if (-not (Test-Path -LiteralPath $key)) { return }
  @(Get-ChildItem -LiteralPath $key | Get-ItemProperty | Where-Object { $_.DisplayName -like "$displayName*" })
}
if ((Test-Path -LiteralPath $dataRoot) -or (Test-Path -LiteralPath $defaultTarget) -or @(Get-Registrations).Count -ne 0) { throw 'Expected fresh hosted Windows runner, no existing app/profile' }
[IO.Directory]::CreateDirectory($EvidencePath) | Out-Null
$evidence=(Resolve-Path -LiteralPath $EvidencePath).Path
function Get-PerfumeRegisteredTarget([object]$entry,[string]$expectedTarget) {
  # Exact observed prior registry identity: InstallLocation can be absent;
  # DisplayIcon is the installed EXE and UninstallString is the same directory.
  $icon=[regex]::Match(([string]$entry.DisplayIcon).Trim(),'^(?:"(?<path>[^"]+)"|(?<path>[^",]+)),0$')
  if(!$icon.Success){throw 'Perfume registration lacks exact executable DisplayIcon'}
  $registeredExe=[IO.Path]::GetFullPath($icon.Groups['path'].Value)
  if(![string]::Equals([IO.Path]::GetFileName($registeredExe),'AlKarnaPerfume.exe',[StringComparison]::OrdinalIgnoreCase)){throw 'Perfume registered executable name changed'}
  $target=[IO.Path]::GetDirectoryName($registeredExe)
  if(![string]::Equals($target,$expectedTarget,[StringComparison]::OrdinalIgnoreCase)){throw 'Perfume registration is outside exact observed prior default directory'}
  if($entry.InstallLocation){
    $declared=[IO.Path]::GetFullPath(([string]$entry.InstallLocation).Trim().Trim('"').TrimEnd('\'))
    if(![string]::Equals($declared,$target,[StringComparison]::OrdinalIgnoreCase)){throw 'Perfume registered InstallLocation disagrees with DisplayIcon'}
  }
  $uninstall=[regex]::Match(([string]$entry.UninstallString).Trim(),'^"(?<path>[^"]+)"\s+/currentuser(?:\s.*)?$',[Text.RegularExpressions.RegexOptions]::IgnoreCase)
  if(!$uninstall.Success){throw 'Perfume registry lacks per-user UninstallString'}
  $uninstaller=[IO.Path]::GetFullPath($uninstall.Groups['path'].Value)
  if(![string]::Equals([IO.Path]::GetDirectoryName($uninstaller),$target,[StringComparison]::OrdinalIgnoreCase) -or ![string]::Equals([IO.Path]::GetFileName($uninstaller),'Uninstall AlKarnaPerfume.exe',[StringComparison]::OrdinalIgnoreCase)){throw 'Perfume registration uninstaller path disagrees with DisplayIcon'}
  return $target
}
# 0.1.44 passed the no-development-state check before and after profile startup.
# Both previous and candidate installers must now omit this path at every depth.
function Assert-NoInstalledDevelopmentState([string]$target) {
  $runtime=Join-Path $target 'resources\alkarna-runtime'
  if(@(Get-ChildItem -LiteralPath $runtime -Recurse -Force | Where-Object {$_.Name -ieq '.dev-data'}).Count -ne 0){throw 'Development state packaged in candidate installer'}
}
function Install-App([string]$file, [string]$version) {
  $job=Start-Process -FilePath $file -ArgumentList '/S','/currentuser' -WindowStyle Hidden -Wait -PassThru
  if($job.ExitCode -ne 0){throw "Installer returned $($job.ExitCode)"}
  $entries=@(Get-Registrations)
  if($entries.Count -ne 1 -or $entries[0].DisplayVersion -ne $version){throw "Expected exactly one uninstall entry for $version"}
  $entry=$entries[0]
  if($Edition -eq 'perfume'){
    $target=Get-PerfumeRegisteredTarget $entry $defaultTarget
  }else{
    $installLocation=if($entry.InstallLocation){$entry.InstallLocation}else{$defaultTarget}
    $target=[IO.Path]::GetFullPath($installLocation.TrimEnd('\'))
  }
  if(!$target.StartsWith($programs.TrimEnd('\')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Installer resolved outside per-user Programs'}
  $exe=Join-Path $target $exeName
  $info=(Get-Item -LiteralPath $exe).VersionInfo
  if($info.ProductVersion -ne $version -and $info.FileVersion -ne $version){throw "Executable version mismatch ($version)"}
  if($info.ProductName -ne $displayName){throw 'Executable product branding changed'}
  if($guid -and $entry.PSChildName.Trim([char[]]'{}').ToLowerInvariant() -ne $guid){throw 'Perfume uninstall registration GUID changed'}
  foreach($required in @('resources\app.asar','resources\alkarna-runtime\server.js')){if(!(Test-Path -LiteralPath (Join-Path $target $required) -PathType Leaf)){throw "Missing installed $required"}}
  if(@(Get-ChildItem -LiteralPath $target -File -Filter 'Uninstall*.exe').Count -ne 1){throw 'Missing or duplicate uninstaller'}
  Assert-NoInstalledDevelopmentState $target
  return [pscustomobject]@{Key=$entry.PSChildName;Target=$target}
}
$old=Install-App $previous $baselineVersion
$priorInstalledExeHash=if($Edition -eq 'perfume'){(Get-FileHash -LiteralPath (Join-Path $old.Target $exeName) -Algorithm SHA256).Hash}else{$null}
$candidateInstalledExeHash=$null
$businessProof=Join-Path $evidence 'prior-installed-synthetic-business.json'
node scripts/installer-upgrade-profile.mjs seed $Edition $old.Target $dataRoot $businessProof
if($LASTEXITCODE -ne 0){throw 'Previous exact installed runtime/SQLite seed failed'}
if($Edition -eq 'perfume'){
  Assert-NoInstalledDevelopmentState $old.Target
  if((Get-FileHash -LiteralPath (Join-Path $old.Target $exeName) -Algorithm SHA256).Hash -ne $priorInstalledExeHash){throw 'Installed prior Perfume executable changed during native profile seed'}
  Write-Host "Verified prior installed Perfume executable SHA-256=$priorInstalledExeHash; no .dev-data before or after profile startup"
}
$database=Join-Path $dataRoot "data\$databaseName"
# Real SQLite above; license/identity/print file bytes below are explicitly synthetic
# file-preservation markers, not signed licenses or proof of live activation validity.
$markerId=[Guid]::NewGuid().ToString()
$markers=@('config\license.alkarna-license','config\install-v7.bin','printing-settings.json')
foreach($relative in $markers){$file=Join-Path $dataRoot $relative; if(Test-Path -LiteralPath $file){throw "Unexpected marker collision $relative"};[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null; [IO.File]::WriteAllText($file,$markerId,[Text.UTF8Encoding]::new($false))}
$passes=@()
foreach($pass in 1,2){
  $before=(Get-FileHash -LiteralPath $database -Algorithm SHA256).Hash
  $next=Install-App $setup $expectedVersion
  if($next.Key -ne $old.Key -or $next.Target -ne $old.Target){throw 'Application moved or Windows uninstall identity changed'}
  if($Edition -eq 'perfume'){
    $currentExeHash=(Get-FileHash -LiteralPath (Join-Path $next.Target $exeName) -Algorithm SHA256).Hash
    if($candidateInstalledExeHash -and $currentExeHash -ne $candidateInstalledExeHash){throw 'Candidate installed executable changed between identical upgrade passes'}
    $candidateInstalledExeHash=$currentExeHash
  }
  if((Get-FileHash -LiteralPath $database -Algorithm SHA256).Hash -ne $before){throw 'Installer altered prior SQLite bytes before app launch'}
  foreach($relative in $markers){if([IO.File]::ReadAllText((Join-Path $dataRoot $relative)) -ne $markerId){throw "Installer modified $relative"}}
  node scripts/installer-upgrade-profile.mjs verify $Edition $next.Target $dataRoot $businessProof
  if($LASTEXITCODE -ne 0){throw 'Updated installed runtime/SQLite preservation failed'}
  Assert-NoInstalledDevelopmentState $next.Target
  if($Edition -eq 'perfume' -and (Get-FileHash -LiteralPath (Join-Path $next.Target $exeName) -Algorithm SHA256).Hash -ne $candidateInstalledExeHash){throw 'Candidate installed executable changed during runtime profile verification'}
  Write-Host 'Actual installed candidate runtime contains no .dev-data before or after profile startup'
  foreach($relative in $markers){if([IO.File]::ReadAllText((Join-Path $dataRoot $relative)) -ne $markerId){throw "Runtime modified file marker $relative"}}
  $passes+=@{pass=$pass;passed=$true;installerPreservedExactDatabaseBytes=$true;installedSqliteOpenedAndCompared=$true;stableUninstallIdentity=$true;syntheticProfileMarkersPreserved=$true}
  Write-Host "In-place $baselineVersion to $expectedVersion pass $pass verified: real installed SQLite + matching Windows registration."
}
$result=@{schema='alkarna-windows-installer-upgrade-v1';edition=$Edition;sourceHead=$env:GITHUB_SHA;runId=$env:GITHUB_RUN_ID;oldVersion=$baselineVersion;newVersion=$expectedVersion;originalInstallerSha256=$priorHash;candidateInstallerSha256=$candidateHash;passes=$passes;passed=$true;licenseMarkerOnly=$true}
if($Edition -eq 'perfume'){
  $result.priorInstalledExeSha256=$priorInstalledExeHash
  $result.candidateInstalledExeSha256=$candidateInstalledExeHash
}
$result | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $evidence 'result.json') -Encoding utf8
