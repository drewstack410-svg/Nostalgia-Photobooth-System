// Hidden watcher: click Print on the Fujifilm INSTAX LINK WIDE window
// whenever it opens. Stays running until the booth process exits.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

internal static class Program
{
    const int BM_CLICK = 0x00F5;
    const uint SWP_NOSIZE = 0x0001;
    const uint SWP_NOMOVE = 0x0002;
    const uint SWP_NOACTIVATE = 0x0010;
    const uint PinFlags = SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE;
    static readonly IntPtr HwndNoTopMost = new IntPtr(-2);
    static readonly string LogPath = Path.Combine(Path.GetTempPath(), "nostalgia-instax-print.log");

    delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lp);
    [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, EnumProc cb, IntPtr lp);
    [DllImport("user32.dll")] static extern int GetWindowText(IntPtr hWnd, StringBuilder s, int n);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

    static int parentPid;
    static IntPtr boothPinned = IntPtr.Zero;
    static bool clickedThisWindow;
    static string lastMissingLog = "";
    static DateTime lastMissingAt = DateTime.MinValue;

    [STAThread]
    static int Main(string[] args)
    {
        parentPid = ParseParentPid(args);
        bool createdNew;
        using (Mutex mutex = new Mutex(false, @"Global\NostalgiaInstaxPrintClicker", out createdNew))
        {
            bool owned = false;
            try
            {
                owned = mutex.WaitOne(0);
            }
            catch (AbandonedMutexException)
            {
                owned = true;
            }
            if (!owned)
            {
                Log("Instax watcher EXE is already running");
                try { Console.WriteLine("Instax watcher EXE is already running"); } catch { }
                return 2;
            }
            try
            {
                Log("instax watcher started");
                try { Console.WriteLine("Instax watcher EXE started"); } catch { }
                Run();
            }
            finally
            {
                UnpinBooth();
                try { mutex.ReleaseMutex(); } catch { }
            }
        }
        return 0;
    }

    static int ParseParentPid(string[] args)
    {
        if (args == null) return 0;
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (string.Equals(args[i], "--parent", StringComparison.OrdinalIgnoreCase))
            {
                int pid;
                if (int.TryParse(args[i + 1], out pid) && pid > 0) return pid;
            }
        }
        return 0;
    }

    static void Run()
    {
        while (true)
        {
            if (ParentGone())
            {
                Log("booth exited, watcher stopping");
                return;
            }

            IntPtr instaxHwnd = FindWindowByTitle("INSTAX LINK", false);
            if (instaxHwnd == IntPtr.Zero)
            {
                clickedThisWindow = false;
                UnpinBooth();
                Thread.Sleep(15);
                continue;
            }

            if (!clickedThisWindow)
            {
                ClickPrint(instaxHwnd);
            }

            Thread.Sleep(15);
        }
    }

    static bool ParentGone()
    {
        if (parentPid <= 0) return false;
        try
        {
            Process parent = Process.GetProcessById(parentPid);
            return parent.HasExited;
        }
        catch
        {
            return true;
        }
    }

    static void UnpinBooth()
    {
        if (boothPinned == IntPtr.Zero) return;
        SetWindowPos(boothPinned, HwndNoTopMost, 0, 0, 0, 0, PinFlags);
        boothPinned = IntPtr.Zero;
    }

    static void ClickPrint(IntPtr instaxHwnd)
    {
        AutomationElement win = null;
        try { win = AutomationElement.FromHandle(instaxHwnd); } catch { }
        if (win == null) return;

        string windowName = "";
        try { windowName = win.Current.Name ?? ""; } catch { }
        Log("window: " + windowName);

        bool clicked = false;
        try
        {
            AutomationElementCollection nodes = win.FindAll(TreeScope.Descendants, Condition.TrueCondition);
            foreach (AutomationElement el in nodes)
            {
                string label = "";
                string kind = "";
                try { label = el.Current.Name ?? ""; } catch { continue; }
                try { kind = el.Current.ControlType.ProgrammaticName ?? ""; } catch { continue; }
                if (kind != "ControlType.Button") continue;
                if (label.IndexOf("Print", StringComparison.OrdinalIgnoreCase) < 0) continue;
                if (label.IndexOf("Setting", StringComparison.OrdinalIgnoreCase) >= 0) continue;

                try
                {
                    object pattern;
                    if (el.TryGetCurrentPattern(InvokePattern.Pattern, out pattern))
                    {
                        ((InvokePattern)pattern).Invoke();
                        clicked = true;
                    }
                }
                catch { }

                try
                {
                    IntPtr buttonHwnd = new IntPtr(el.Current.NativeWindowHandle);
                    if (buttonHwnd != IntPtr.Zero)
                    {
                        SendMessage(buttonHwnd, BM_CLICK, IntPtr.Zero, IntPtr.Zero);
                        clicked = true;
                    }
                }
                catch { }

                if (clicked)
                {
                    clickedThisWindow = true;
                    Log("Print clicked: " + label);
                }
                break;
            }
        }
        catch (Exception ex)
        {
            Log("could not read Print button: " + ex.Message);
        }

        if (!clicked)
        {
            IntPtr child = FindChildPrintButton(instaxHwnd);
            if (child != IntPtr.Zero)
            {
                SendMessage(child, BM_CLICK, IntPtr.Zero, IntPtr.Zero);
                clicked = true;
                clickedThisWindow = true;
                Log("Print clicked via child window");
            }
            else
            {
                LogMissingPrint();
            }
        }

    }

    static void LogMissingPrint()
    {
        DateTime now = DateTime.Now;
        if (lastMissingLog == "Print button not found" && (now - lastMissingAt).TotalSeconds < 2)
            return;
        lastMissingLog = "Print button not found";
        lastMissingAt = now;
        Log("Print button not found");
    }

    static IntPtr FindWindowByTitle(string needle, bool visibleOnly)
    {
        IntPtr found = IntPtr.Zero;
        EnumProc cb = delegate(IntPtr h, IntPtr lp)
        {
            if (visibleOnly && !IsWindowVisible(h)) return true;
            StringBuilder sb = new StringBuilder(512);
            GetWindowText(h, sb, 512);
            if (sb.ToString().IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0)
            {
                found = h;
                return false;
            }
            return true;
        };
        EnumWindows(cb, IntPtr.Zero);
        GC.KeepAlive(cb);
        return found;
    }

    static IntPtr FindChildPrintButton(IntPtr parent)
    {
        IntPtr found = IntPtr.Zero;
        EnumProc cb = delegate(IntPtr h, IntPtr lp)
        {
            StringBuilder sb = new StringBuilder(128);
            GetWindowText(h, sb, 128);
            string text = sb.ToString();
            if (text == "Print" || text == "&Print")
            {
                found = h;
                return false;
            }
            return true;
        };
        EnumChildWindows(parent, cb, IntPtr.Zero);
        GC.KeepAlive(cb);
        return found;
    }

    static void Log(string message)
    {
        try
        {
            File.AppendAllText(LogPath, DateTime.Now.ToString("HH:mm:ss") + " " + message + Environment.NewLine);
        }
        catch { }
    }
}
