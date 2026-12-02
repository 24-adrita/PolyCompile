#Requires -Version 5.1
<#
.SYNOPSIS
    Checks that all tools required by MultiLang Compiler Lab are available on PATH.
.DESCRIPTION
    Verifies: python, node, gcc, g++, java, javac
    Prints OK or MISSING for each, then exits with code 0 (all OK) or 1 (any missing).
#>

$tools = @(
    @{ Name = "python";  Args = "--version"; Label = "Python  " },
    @{ Name = "node";    Args = "--version"; Label = "Node.js " },
    @{ Name = "gcc";     Args = "--version"; Label = "GCC     " },
    @{ Name = "g++";     Args = "--version"; Label = "G++     " },
    @{ Name = "java";    Args = "-version";  Label = "Java    " },
    @{ Name = "javac";   Args = "-version";  Label = "javac   " }
)

$allOk = $true

Write-Host ""
Write-Host "MultiLang Compiler Lab — Environment Check" -ForegroundColor Cyan
Write-Host ("=" * 48) -ForegroundColor Cyan
Write-Host ""

foreach ($t in $tools) {
    $found = Get-Command $t.Name -ErrorAction SilentlyContinue
    if ($found) {
        try {
            $ver = & $t.Name $t.Args 2>&1 | Select-Object -First 1
            Write-Host ("  [OK]     {0}  {1}" -f $t.Label, $ver) -ForegroundColor Green
        } catch {
            Write-Host ("  [OK]     {0}  (version unknown)" -f $t.Label) -ForegroundColor Green
        }
    } else {
        Write-Host ("  [MISSING] {0}" -f $t.Label) -ForegroundColor Red
        $allOk = $false
    }
}

Write-Host ""
if ($allOk) {
    Write-Host "All tools found. Environment is ready." -ForegroundColor Green
    exit 0
} else {
    Write-Host "One or more tools are missing. Install them and re-run this check." -ForegroundColor Yellow
    exit 1
}
