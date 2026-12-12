using System;
using System.Diagnostics;
using System.IO;

class VILauncherWrapper
{
    static void Main(string[] args)
    {
        string scriptDir = AppDomain.CurrentDomain.BaseDirectory;
        string psScript = Path.Combine(scriptDir, "VI-Launcher.ps1");
        if (!File.Exists(psScript))
        {
            Console.Error.WriteLine("VI-Launcher.ps1 not found beside this exe.");
            Environment.Exit(1);
            return;
        }

        string psArgs = "-NoProfile -ExecutionPolicy Bypass -File \"" + psScript + "\"";

#if PRESET_PC && QUICK
        psArgs += " -Preset PC -Quick";
#elif PRESET_ALLY && QUICK
        psArgs += " -Preset Ally -Quick";
#elif PULL
        psArgs += " -Pull";
#endif
        // WINDOWED: no extra args

        var psi = new ProcessStartInfo
        {
            FileName = "powershell.exe",
            Arguments = psArgs,
            WorkingDirectory = scriptDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            WindowStyle = ProcessWindowStyle.Hidden
        };

        try
        {
            using (var proc = Process.Start(psi))
            {
                if (proc != null) proc.WaitForExit();
            }
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine("Failed to start PowerShell: " + ex.Message);
            Environment.Exit(1);
        }
    }
}