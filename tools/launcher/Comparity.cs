// Starter für Comparity: startet den Server (falls er nicht schon läuft) und öffnet die App im Browser.
// Kompilieren: tools\launcher\build.ps1
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;

class ComparityLauncher
{
    static string Url = "http://127.0.0.1:3100/"; // Server lauscht nur auf IPv4

    /// Port wie der Server bestimmen: Umgebungsvariable, dann .env, sonst 3100
    static string FindPort(string root)
    {
        var port = Environment.GetEnvironmentVariable("PORT");
        var env = Path.Combine(root, ".env");
        if (string.IsNullOrEmpty(port) && File.Exists(env))
            foreach (var line in File.ReadAllLines(env))
                if (line.StartsWith("PORT=")) port = line.Substring(5).Trim();
        int n;
        return int.TryParse(port, out n) ? n.ToString() : "3100";
    }

    /// Erster Start: .env aus der Vorlage anlegen und zum Ausfüllen öffnen
    static void FirstRun(string root)
    {
        var env = Path.Combine(root, ".env");
        var example = Path.Combine(root, ".env.example");
        if (File.Exists(env) || !File.Exists(example)) return;
        File.Copy(example, env);
        Console.WriteLine("Willkommen bei Comparity! Einmalige Einrichtung:");
        Console.WriteLine();
        Console.WriteLine("  1. Auf https://www.warcraftlogs.com/api/clients/ einen Client anlegen");
        Console.WriteLine("     (Redirect-URL: http://localhost).");
        Console.WriteLine("  2. Client-ID und Client-Secret in die geöffnete Datei .env eintragen und speichern.");
        Console.WriteLine("  3. Hier die Eingabetaste drücken.");
        Console.WriteLine();
        try { Process.Start("notepad.exe", "\"" + env + "\""); } catch { }
        Console.ReadLine();
    }

    static bool ServerRuns()
    {
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(Url + "api/status");
            req.Timeout = 1500;
            using (var res = (HttpWebResponse)req.GetResponse()) return res.StatusCode == HttpStatusCode.OK;
        }
        catch { return false; }
    }

    static string FindNode(string root)
    {
        // Das Download-Paket bringt Node.js mit
        var own = Path.Combine(root, "node", "node.exe");
        if (File.Exists(own)) return own;
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try { var p = Path.Combine(dir.Trim(), "node.exe"); if (File.Exists(p)) return p; } catch { }
        }
        var std = @"C:\Program Files\nodejs\node.exe";
        return File.Exists(std) ? std : null;
    }

    static void OpenBrowser() { Process.Start(new ProcessStartInfo(Url) { UseShellExecute = true }); }

    static int Main()
    {
        Console.Title = "Comparity";
        // Projektordner = Ordner dieser .exe
        var root = AppDomain.CurrentDomain.BaseDirectory;
        Url = "http://127.0.0.1:" + FindPort(root) + "/";
        if (ServerRuns())
        {
            Console.WriteLine("Comparity läuft bereits. Öffne " + Url);
            OpenBrowser();
            return 0;
        }

        if (!File.Exists(Path.Combine(root, "server", "index.js")))
        {
            Console.WriteLine("server\\index.js nicht gefunden. Bitte die ZIP-Datei zuerst vollständig entpacken; die Comparity.exe muss im Projektordner liegen.");
            Console.ReadKey();
            return 1;
        }
        var node = FindNode(root);
        if (node == null)
        {
            Console.WriteLine("Node.js nicht gefunden. Bitte Node.js installieren (https://nodejs.org).");
            Console.ReadKey();
            return 1;
        }

        FirstRun(root);
        Url = "http://127.0.0.1:" + FindPort(root) + "/";

        Console.WriteLine("Starte Comparity … (dieses Fenster offen lassen, Schließen beendet die App)");
        var psi = new ProcessStartInfo(node, "--env-file-if-exists=.env server/index.js")
        {
            WorkingDirectory = root,
            UseShellExecute = false,
        };
        var proc = Process.Start(psi);

        // Warten, bis der Server antwortet, dann Browser öffnen
        for (int i = 0; i < 40 && !proc.HasExited; i++)
        {
            if (ServerRuns()) { OpenBrowser(); break; }
            Thread.Sleep(250);
        }

        proc.WaitForExit();
        if (proc.ExitCode != 0)
        {
            Console.WriteLine();
            Console.WriteLine("Der Server wurde mit Fehler beendet (Code " + proc.ExitCode + "). Taste drücken zum Schließen.");
            Console.ReadKey();
        }
        return proc.ExitCode;
    }
}
