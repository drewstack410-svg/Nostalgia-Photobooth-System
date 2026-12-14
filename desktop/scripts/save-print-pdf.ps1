# Clicks Save on the Microsoft Print to PDF dialog while it stays behind the booth.
$log = Join-Path $env:TEMP "nostalgia-pdf-save.log"
function Log($m) { Add-Content -Path $log -Value ("{0} {1}" -f (Get-Date -Format "HH:mm:ss"), $m) }
Log "watcher started"
Add-Type -AssemblyName UIAutomationClient

function Find-SaveDialog {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $children = $root.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($child in $children) {
        $name = ""
        try { $name = [string]$child.Current.Name } catch { continue }
        if ($name -like "*Save Print Output As*" -or $name -like "*Save As*") {
            return $child
        }
    }
    return $null
}

$deadline = (Get-Date).AddSeconds(50)
$win = $null
$logged = $false
while ((Get-Date) -lt $deadline) {
    $win = Find-SaveDialog
    if ($win) { break }
    if (-not $logged -and ((Get-Date).AddSeconds(40) -gt $deadline)) {
        $logged = $true
        $root = [System.Windows.Automation.AutomationElement]::RootElement
        $children = $root.FindAll(
            [System.Windows.Automation.TreeScope]::Children,
            [System.Windows.Automation.Condition]::TrueCondition)
        $names = @()
        foreach ($child in $children) {
            try { $names += [string]$child.Current.Name } catch {}
        }
        Log ("open windows: " + (($names | Where-Object { $_ }) -join " | "))
    }
    Start-Sleep -Milliseconds 200
}
if (-not $win) { Log "dialog not found"; exit 1 }
Log ("dialog found: " + $win.Current.Name)

try {
    $hwnd = [IntPtr]$win.Current.NativeWindowHandle
    Add-Type @"
using System;
using System.Runtime.InteropServices;
public class PdfDlg2 {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
}
"@
    [void][PdfDlg2]::SetWindowPos($hwnd, [IntPtr]1, 0, 0, 0, 0, 0x0013)
} catch {
    Log ("could not push dialog back: " + $_.Exception.Message)
}

Start-Sleep -Seconds 5
$win = Find-SaveDialog
if (-not $win) { Log "dialog closed before save"; exit 0 }

$file = "nostalgia_" + (Get-Date -Format "yyyyMMdd_HHmmss") + ".pdf"
$nodes = $win.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    [System.Windows.Automation.Condition]::TrueCondition)
foreach ($el in $nodes) {
    $label = ""
    try { $label = [string]$el.Current.Name } catch { continue }
    if ($label -notmatch "File name") { continue }
    try {
        $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($file)
        Log "filename set to $file"
    } catch {
        Log ("filename failed: " + $_.Exception.Message)
    }
}

$clicked = $false
foreach ($el in $nodes) {
    $label = ""
    $kind = ""
    try { $label = [string]$el.Current.Name } catch { continue }
    try { $kind = [string]$el.Current.ControlType.ProgrammaticName } catch { continue }
    if ($kind -ne "ControlType.Button") { continue }
    if ($label -ne "Save" -and $label -ne "&Save") { continue }
    try {
        $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        Log "Save invoked"
        $clicked = $true
        break
    } catch {
        try {
            $el.GetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern).DoDefaultAction()
            Log "Save default action"
            $clicked = $true
            break
        } catch {
            Log ("Save click failed: " + $_.Exception.Message)
        }
    }
}
if (-not $clicked) { Log "Save button not found"; exit 1 }
exit 0
