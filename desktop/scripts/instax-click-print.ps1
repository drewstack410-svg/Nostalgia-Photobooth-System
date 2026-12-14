# Clicks Print on the Fujifilm INSTAX LINK WIDE settings window whenever it opens.
Add-Type -AssemblyName UIAutomationClient
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class InstaxClick {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr lp);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr lp);
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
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

function Find-InstaxHwnd {
    $script:hit = [IntPtr]::Zero
    $cb = [InstaxClick+EnumProc]{
        param($h, $l)
        $sb = New-Object System.Text.StringBuilder 256
        [void][InstaxClick]::GetWindowText($h, $sb, 256)
        if ($sb.ToString() -like "*INSTAX*") { $script:hit = $h; return $false }
        return $true
    }
    [void][InstaxClick]::EnumWindows($cb, [IntPtr]::Zero)
    return $script:hit
}

$boothPinned = [IntPtr]::Zero
$clickedThisWindow = $false
$seen = $false
$deadline = (Get-Date).AddSeconds(90)
while ($true) {
    if ((Get-Date) -gt $deadline -and -not $seen) { Log "instax never opened"; exit 0 }
    $fastHwnd = Find-InstaxHwnd
    if ($fastHwnd -eq [IntPtr]::Zero) {
        if ($seen) {
            Log "instax closed, watcher stopping"
            if ($boothPinned -ne [IntPtr]::Zero) {
                [void][InstaxClick]::SetWindowPos($boothPinned, [InstaxClick]::NoTopMost, 0, 0, 0, 0, 0x0013)
            }
            exit 0
        }
        $clickedThisWindow = $false
    } else {
        $seen = $true
    }
    if ($fastHwnd -eq [IntPtr]::Zero -and $boothPinned -ne [IntPtr]::Zero) {
        [void][InstaxClick]::SetWindowPos($boothPinned, [InstaxClick]::NoTopMost, 0, 0, 0, 0, 0x0013)
        $boothPinned = [IntPtr]::Zero
    }
    if ($fastHwnd -ne [IntPtr]::Zero) {
        # Booth covers the dialog immediately. Do not hide it yet — hiding
        # removes the Print button before it can be clicked.
        $booth = Find-BoothWindow
        if ($booth -ne [IntPtr]::Zero) {
            $boothPinned = $booth
            [void][InstaxClick]::SetWindowPos($booth, [InstaxClick]::TopMost, 0, 0, 0, 0, 0x0013)
            [void][InstaxClick]::SetForegroundWindow($booth)
        }
    }
    $win = $null
    if ($fastHwnd -ne [IntPtr]::Zero -and -not $clickedThisWindow) {
        try { $win = [System.Windows.Automation.AutomationElement]::FromHandle($fastHwnd) } catch {}
    }
    if ($win -and -not $clickedThisWindow) {
        $instaxHwnd = $fastHwnd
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
            if ($clicked) { $clickedThisWindow = $true; Log "Print clicked: $label" }
            break
        }
        if (-not $clicked) {
            $script:childHit = [IntPtr]::Zero
            $childCb = [InstaxClick+EnumProc]{
                param($h, $l)
                $sb = New-Object System.Text.StringBuilder 128
                [void][InstaxClick]::GetWindowText($h, $sb, 128)
                $text = $sb.ToString()
                if ($text -eq "Print" -or $text -eq "&Print") { $script:childHit = $h; return $false }
                return $true
            }
            [void][InstaxClick]::EnumChildWindows($fastHwnd, $childCb, [IntPtr]::Zero)
            if ($script:childHit -ne [IntPtr]::Zero) {
                [void][InstaxClick]::SendMessage($script:childHit, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero)
                $clicked = $true
                $clickedThisWindow = $true
                Log "Print clicked via child window"
            } else {
                Log "Print button not found"
            }
        }
        try {
            if ($instaxHwnd -ne [IntPtr]::Zero) {
                # Minimized on the taskbar after Print is clicked.
                [void][InstaxClick]::ShowWindow($instaxHwnd, 9)
                [void][InstaxClick]::ShowWindow($instaxHwnd, 7)
            }
        } catch {
            Log ("could not place windows: " + $_.Exception.Message)
        }
    }
    Start-Sleep -Milliseconds 15
}
