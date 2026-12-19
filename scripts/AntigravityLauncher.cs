using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("Antigravity Patcher")]
[assembly: AssemblyDescription("GUI Launcher for Antigravity Patcher")]
[assembly: AssemblyProduct("Antigravity Patcher")]
[assembly: AssemblyVersion("1.12.0.0")]
[assembly: AssemblyFileVersion("1.12.0.0")]

internal static class AntigravityLauncher
{
    private const string AppTitle = "Antigravity Patcher";

    [STAThread]
    private static void Main()
    {
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string gui = Path.Combine(folder, "src", "gui", "server.js");
        if (!File.Exists(gui))
        {
            MessageBox.Show(
                "فایل‌های برنامه پیدا نشدند. فایل اجرایی را از پوشهٔ کامل برنامه اجرا کنید.",
                AppTitle,
                MessageBoxButtons.OK,
                MessageBoxIcon.Error
            );
            return;
        }

        string olderVersion;
        string node = FindSupportedNode(out olderVersion);
        if (node == null)
        {
            string msg = olderVersion != null
                ? "نسخهٔ فعلی Node.js (" + olderVersion + ") قدیمی است. برای اجرای برنامه، Node.js نسخهٔ 22.12 یا بالاتر را نصب کنید."
                : "Node.js نسخهٔ 22.12 یا بالاتر روی سیستم پیدا نشد. ابتدا Node.js را نصب کنید.";
            MessageBox.Show(msg, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        StopStaleGuiProcesses();

        try
        {
            var start = new ProcessStartInfo
            {
                FileName = node,
                Arguments = "\"" + gui + "\"",
                WorkingDirectory = folder,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            using (Process proc = Process.Start(start))
            {
                if (proc != null && proc.WaitForExit(1200) && proc.ExitCode != 0)
                {
                    MessageBox.Show(
                        "اجرای رابط گرافیکی با خطا متوقف شد (کد خروجی: " + proc.ExitCode + ").",
                        AppTitle,
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
            }
        }
        catch (Exception ex)
        {
            MessageBox.Show("برنامه اجرا نشد: " + ex.Message, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private static string FindSupportedNode(out string olderVersionFound)
    {
        olderVersionFound = null;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var candidates = new List<string>();

        Action<string> addCandidate = path =>
        {
            if (string.IsNullOrWhiteSpace(path)) return;
            string full;
            try
            {
                full = Path.GetFullPath(path.Trim().Trim('"'));
            }
            catch
            {
                return;
            }
            if (seen.Add(full)) candidates.Add(full);
        };

        string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

        if (!string.IsNullOrEmpty(programFiles)) addCandidate(Path.Combine(programFiles, "nodejs", "node.exe"));
        if (!string.IsNullOrEmpty(programFilesX86)) addCandidate(Path.Combine(programFilesX86, "nodejs", "node.exe"));
        if (!string.IsNullOrEmpty(local)) addCandidate(Path.Combine(local, "Programs", "nodejs", "node.exe"));

        string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        foreach (string entry in pathEnv.Split(Path.PathSeparator))
        {
            string directory = entry.Trim().Trim('"');
            if (directory.Length == 0) continue;
            addCandidate(Path.Combine(directory, "node.exe"));
        }

        foreach (string candidate in candidates)
        {
            if (!File.Exists(candidate)) continue;
            string versionText;
            int major;
            int minor;
            if (ReadNodeMajorMinorVersion(candidate, out major, out minor, out versionText))
            {
                if (major > 22 || (major == 22 && minor >= 12)) return candidate;
                if (olderVersionFound == null) olderVersionFound = versionText;
            }
        }

        return null;
    }

    private static bool ReadNodeMajorMinorVersion(string nodePath, out int major, out int minor, out string versionText)
    {
        major = -1;
        minor = -1;
        versionText = null;
        try
        {
            var psi = new ProcessStartInfo
            {
                FileName = nodePath,
                Arguments = "--version",
                UseShellExecute = false,
                RedirectStandardOutput = true,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            using (Process proc = Process.Start(psi))
            {
                if (proc == null) return false;
                string output = proc.StandardOutput.ReadToEnd().Trim();
                if (!proc.WaitForExit(3000) || proc.ExitCode != 0) return false;
                versionText = output;
                string clean = output.StartsWith("v", StringComparison.OrdinalIgnoreCase)
                    ? output.Substring(1)
                    : output;
                string[] parts = clean.Split('.');
                if (parts.Length < 2) return false;
                if (!int.TryParse(parts[0], out major)) return false;
                if (!int.TryParse(parts[1], out minor)) return false;
                return true;
            }
        }
        catch
        {
            return false;
        }
    }

    private static void StopStaleGuiProcesses()
    {
        try
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string expectedGui = Path.GetFullPath(Path.Combine(baseDir, "src", "gui", "server.js"));
            string legacyGui = Path.GetFullPath(Path.Combine(baseDir, "font-gui.js"));
            using (var searcher = new ManagementObjectSearcher("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name = 'node.exe'"))
            using (ManagementObjectCollection results = searcher.Get())
            {
                foreach (ManagementObject obj in results)
                {
                    string cmd = obj["CommandLine"] as string;
                    if (string.IsNullOrEmpty(cmd)) continue;
                    bool matchesCurrent = cmd.IndexOf(expectedGui, StringComparison.OrdinalIgnoreCase) >= 0;
                    bool matchesLegacy = cmd.IndexOf(legacyGui, StringComparison.OrdinalIgnoreCase) >= 0;
                    if (!matchesCurrent && !matchesLegacy)
                    {
                        continue;
                    }
                    object pidObj = obj["ProcessId"];
                    if (pidObj == null) continue;
                    int pid = Convert.ToInt32(pidObj);
                    try
                    {
                        using (Process p = Process.GetProcessById(pid))
                        {
                            p.Kill();
                            p.WaitForExit(1500);
                        }
                    }
                    catch
                    {
                    }
                }
            }
        }
        catch
        {
        }
    }
}
