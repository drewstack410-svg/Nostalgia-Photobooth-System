# Clicks Print on the Fujifilm INSTAX LINK WIDE settings window whenever it opens.
Add-Type -AssemblyName UIAutomationClient
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class InstaxClick {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);
  public static readonly IntPtr Bottom = new IntPtr(1);
  public static readonly IntPtr TopMost = new IntPtr(-1);
  public static readonly IntPtr NoTopMost = new IntPtr(-2);
}
"@
$log = Join-Path $env:TEMP "nostalgia-instax-print.log"
function Log($m) { Add-Content -Path $log -Value ("{0} {1}" -f (Get-Date -Format "HH:mm:ss"), $m) }
Log "instax watcher started"

function Find-InstaxWindow {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $children = $root.FindAll(
        [System.Windows.Automation.TreeScope]::Children,
        [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($child in $children) {
        $name = ""
        try { $name = [string]$child.Current.Name } catch { continue }
        if ($name -like "*INSTAX*") { return $child }
    }
    $script:hit = [IntPtr]::Zero
    $cb = [InstaxClick+EnumProc]{
        param($h, $l)
        if (-not [InstaxClick]::IsWindowVisible($h)) { return $true }
        $sb = New-Object System.Text.StringBuilder 512
        [void][InstaxClick]::GetWindowText($h, $sb, 512)
        if ($sb.ToString() -like "*INSTAX*") { $script:hit = $h; return $false }
        return $true
    }
    [void][InstaxClick]::EnumWindows($cb, [IntPtr]::Zero)
    if ($script:hit -ne [IntPtr]::Zero) {
        return [System.Windows.Automation.AutomationElement]::FromHandle($script:hit)
    }
    return $null
}

function Find-BoothWindow {
    $script:booth = [IntPtr]::Zero
    $cb = [InstaxClick+EnumProc]{
        param($h, $l)
        if (-not [InstaxClick]::IsWindowVisible($h)) { return $true }
        $sb = New-Object System.Text.StringBuilder 512
        [void][InstaxClick]::GetWindowText($h, $sb, 512)
        $title = $sb.ToString()
        if ($title -like "*NOSTALGIA*") { $script:booth = $h; return $false }
        return $true
    }
    [void][InstaxClick]::EnumWindows($cb, [IntPtr]::Zero)
    return $script:booth
}

$boothPinned = [IntPtr]::Zero
while ($true) {
    $win = Find-InstaxWindow
    if (-not $win -and $boothPinned -ne [IntPtr]::Zero) {
        [void][InstaxClick]::SetWindowPos($boothPinned, [InstaxClick]::NoTopMost, 0, 0, 0, 0, 0x0013)
        $boothPinned = [IntPtr]::Zero
    }
    if ($win) {
        try {
            $instaxHwnd = [IntPtr]$win.Current.NativeWindowHandle
            # Minimize without activating: stays on the taskbar, not on top of the booth.
            [void][InstaxClick]::ShowWindow($instaxHwnd, 7)
            $booth = Find-BoothWindow
            if ($booth -ne [IntPtr]::Zero) {
                $boothPinned = $booth
                [void][InstaxClick]::SetWindowPos($booth, [InstaxClick]::TopMost, 0, 0, 0, 0, 0x0013)
                [void][InstaxClick]::SetForegroundWindow($booth)
            }
        } catch {
            Log ("could not place windows: " + $_.Exception.Message)
        }
        Log ("window: " + $win.Current.Name)
        $nodes = $win.FindAll(
            [System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition)
        $clicked = $false
        foreach ($el in $nodes) {
            $label = ""
            $kind = ""
            try { $label = [string]$el.Current.Name } catch { continue }
            try { $kind = [string]$el.Current.ControlType.ProgrammaticName } catch { continue }
            if ($kind -ne "ControlType.Button") { continue }
            if ($label -notmatch "Print") { continue }
            if ($label -match "Setting") { continue }
            try {
                $el.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
                $clicked = $true
            } catch {}
            if (-not $clicked) {
                try {
                    $el.GetCurrentPattern([System.Windows.Automation.LegacyIAccessiblePattern]::Pattern).DoDefaultAction()
                    $clicked = $true
                } catch {}
            }
            try {
                $bh = [IntPtr]$el.Current.NativeWindowHandle
                if ($bh -ne [IntPtr]::Zero) {
                    [void][InstaxClick]::SendMessage($bh, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
                    $clicked = $true
                }
            } catch {}
            if ($clicked) { Log "Print clicked: $label" }
            Start-Sleep -Seconds 2
            break
        }
        if (-not $clicked) { Log "Print button not found" }
    }
    Start-Sleep -Milliseconds 40
}
