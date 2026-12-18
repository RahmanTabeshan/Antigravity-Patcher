// Legacy minimal launcher source, kept for reference.
// The shipped `Antigravity Patcher.exe` is prebuilt: it additionally validates the installed
// Node.js version (>= 18), reports non-zero exit codes, and stops stale font-gui.js servers
// before launching a fresh instance. Branding strings: "Antigravity Patcher" / "Antigravity Patcher.exe".
using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

internal static class AntigravityLauncher
{
    [STAThread]
    private static void Main()
    {
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string gui = Path.Combine(folder, "font-gui.js");
        if (!File.Exists(gui))
        {
            MessageBox.Show("فایل‌های برنامه پیدا نشدند. فایل اجرایی را از پوشهٔ کامل برنامه اجرا کنید.", "Antigravity Patcher", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }

        string node = FindNode();
        if (node == null)
        {
            MessageBox.Show("Node.js نسخهٔ 18 یا بالاتر روی سیستم پیدا نشد. ابتدا Node.js را نصب کنید.", "Antigravity Patcher", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return;
        }

        try
        {
            var start = new ProcessStartInfo
            {
                FileName = node,
                Arguments = "\"font-gui.js\"",
                WorkingDirectory = folder,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            };
            Process.Start(start);
        }
        catch (Exception ex)
        {
            MessageBox.Show("برنامه اجرا نشد: " + ex.Message, "Antigravity Patcher", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }

    private static string FindNode()
    {
        string programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string[] known = {
            Path.Combine(programFiles, "nodejs", "node.exe"),
            Path.Combine(local, "Programs", "nodejs", "node.exe")
        };
        foreach (string candidate in known) if (File.Exists(candidate)) return candidate;

        string path = Environment.GetEnvironmentVariable("PATH") ?? String.Empty;
        foreach (string entry in path.Split(Path.PathSeparator))
        {
            string directory = entry.Trim().Trim('"');
            if (directory.Length == 0) continue;
            string candidate = Path.Combine(directory, "node.exe");
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }
}
