using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Text;
using System.Threading;
using System.Windows.Forms;

/**
 * DBShell 发布工具 —— 轻量启动器（约 40 KB）。
 *
 * 它本身只做四件事：
 *   1. 把内嵌的 app.zip（几十 KB 的页面 + 发布逻辑）解到 %LOCALAPPDATA%\DBShell发布工具\app
 *   2. 找到本机 Node（发布工具运行需要 Node 20+）
 *   3. 后台启动 node tools\publisher\server.mjs --no-open --allow-shutdown --url-file ...
 *   4. 等它把地址写进文件后，用默认浏览器打开
 *
 * 所以体积很小，但要求机器上装了 Node。页面上的「关闭工具」按钮可以停掉服务。
 */
static class Program
{
    const string PRODUCT = "DBShell发布工具";

    /** 这次打包的指纹：scripts/build-publisher-launcher.mjs 生成 BuildInfo.cs 时写进来 */
    static readonly string APP_BUILD = BuildInfo.Build;

    /** 上一次启动、现在还活着的服务 */
    class RunningInfo
    {
        public string Url = "";
        public int Pid = 0;
        public string Build = "";
        public bool Busy = false;
    }

    static string RootDir()
    {
        string custom = Environment.GetEnvironmentVariable("PUBLISHER_LAUNCHER_DIR");
        if (custom != null && custom.Trim().Length > 0) return custom.Trim();
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            PRODUCT);
    }

    static string AppDir() { return Path.Combine(RootDir(), "app"); }
    static string ConfigPath()
    {
        string custom = Environment.GetEnvironmentVariable("PUBLISHER_CONFIG");
        if (custom != null && custom.Trim().Length > 0) return custom.Trim();
        return Path.Combine(RootDir(), "publisher-config.local.json");
    }
    static string UrlFile() { return Path.Combine(RootDir(), "last-url.txt"); }

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            Directory.CreateDirectory(RootDir());

            // 已经在跑：同版本直接打开；旧版本先停掉再起新的，否则页面永远是旧界面
            RunningInfo running = ProbeRunning();
            if (running != null && running.Build.Length > 0 && running.Build == APP_BUILD)
            {
                OpenUrl(running.Url, false);
                return 0;
            }
            if (running != null)
            {
                if (running.Busy)
                {
                    MessageBox.Show(
                        "这台电脑上的发布工具正在发布中（旧版本），先别重启。\n\n等这次发布完成后再双击本程序，就能用上新界面。",
                        PRODUCT, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    OpenUrl(running.Url, false);
                    return 0;
                }
                StopStaleServer(running.Pid);
                WaitForServerStop(running.Url, 4000);
            }

            ExtractApp();
            EnsureConfig();

            string node = FindNode();
            if (node == null)
            {
                MessageBox.Show(
                    "没有找到 Node.js。\n\n发布工具需要本机安装 Node.js 20 或更高版本：\nhttps://nodejs.org/\n\n装好后重新双击本程序即可。",
                    PRODUCT, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return 1;
            }

            string urlFile = UrlFile() + ".tmp";
            if (File.Exists(urlFile)) File.Delete(urlFile);

            string script = Path.Combine(AppDir(), "tools", "publisher", "server.mjs");
            string arguments = Quote(script) + " --no-open --allow-shutdown --url-file " + Quote(urlFile);

            ProcessStartInfo start = new ProcessStartInfo();
            start.FileName = node;
            start.Arguments = arguments;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.WorkingDirectory = AppDir();
            start.EnvironmentVariables["PUBLISHER_CONFIG"] = ConfigPath();
            start.EnvironmentVariables["PUBLISHER_ALLOW_SHUTDOWN"] = "1";
            start.EnvironmentVariables["PUBLISHER_APP_BUILD"] = APP_BUILD;
            try
            {
                string exeDir = Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName);
                if (exeDir != null && exeDir.Length > 0) start.EnvironmentVariables["PUBLISHER_INITIAL_DIR"] = exeDir;
            }
            catch { }

            Process child = Process.Start(start);
            string url = WaitForUrl(urlFile, child, 20000);
            if (url == null)
            {
                string hint = child != null && child.HasExited
                    ? "\n\n（Node 进程已退出，退出码 " + child.ExitCode + "）"
                    : "\n\n（Node 进程没有写出地址，可能启动超时）";
                MessageBox.Show(
                    "发布工具启动失败。" + hint +
                    "\n\n可以试着在命令行运行以下命令看详细报错：\n" +
                    node + " " + arguments,
                    PRODUCT, MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }

            try { File.WriteAllText(UrlFile(), url, new UTF8Encoding(false)); } catch { }
            OpenUrl(url, true);
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show("发布工具启动失败：\n" + ex.Message, PRODUCT, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    /** 上次启动的服务还活着就返回它的地址和版本指纹 */
    static RunningInfo ProbeRunning()
    {
        try
        {
            if (!File.Exists(UrlFile())) return null;
            string url = File.ReadAllText(UrlFile()).Trim();
            if (url.Length == 0) return null;
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url + "api/health");
            request.Timeout = 800;
            request.ReadWriteTimeout = 800;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            {
                if ((int)response.StatusCode != 200) return null;
                string text;
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                {
                    text = reader.ReadToEnd();
                }
                RunningInfo info = new RunningInfo();
                info.Url = url;
                info.Pid = JsonInt(text, "pid");
                info.Build = JsonText(text, "build");
                info.Busy = JsonBool(text, "busy");
                return info;
            }
        }
        catch
        {
            // 没在跑（或上次的地址失效）
        }
        return null;
    }

    /** 健康检查的 JSON 格式是固定的，直接正则取字段，省得引额外的 JSON 库 */
    static int JsonInt(string json, string key)
    {
        System.Text.RegularExpressions.Match match = System.Text.RegularExpressions.Regex.Match(
            json, "\"" + key + "\"\\s*:\\s*(\\d+)");
        int value;
        return match.Success && int.TryParse(match.Groups[1].Value, out value) ? value : 0;
    }

    static string JsonText(string json, string key)
    {
        System.Text.RegularExpressions.Match match = System.Text.RegularExpressions.Regex.Match(
            json, "\"" + key + "\"\\s*:\\s*\"([^\"]*)\"");
        return match.Success ? match.Groups[1].Value : "";
    }

    static bool JsonBool(string json, string key)
    {
        System.Text.RegularExpressions.Match match = System.Text.RegularExpressions.Regex.Match(
            json, "\"" + key + "\"\\s*:\\s*(true|false)");
        return match.Success && match.Groups[1].Value == "true";
    }

    /** 停掉旧版本服务：只杀 node 进程，别误伤别的程序 */
    static void StopStaleServer(int pid)
    {
        if (pid <= 0) return;
        try
        {
            Process process = Process.GetProcessById(pid);
            if (!string.Equals(process.ProcessName, "node", StringComparison.OrdinalIgnoreCase)) return;
            process.Kill();
            process.WaitForExit(3000);
        }
        catch
        {
            // 已经退出了
        }
    }

    /** 等旧服务真的不再响应（最多等 timeoutMs） */
    static void WaitForServerStop(string baseUrl, int timeoutMs)
    {
        int waited = 0;
        while (waited < timeoutMs)
        {
            try
            {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create(baseUrl + "api/health");
                request.Timeout = 400;
                request.ReadWriteTimeout = 400;
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                {
                    if ((int)response.StatusCode != 200) return;
                }
            }
            catch
            {
                return;
            }
            Thread.Sleep(150);
            waited += 150;
        }
    }

    /** 把内嵌的 app.zip 解出来（每次覆盖，保证和 exe 同版本） */
    static void ExtractApp()
    {
        string app = AppDir();
        try
        {
            if (Directory.Exists(app)) Directory.Delete(app, true);
        }
        catch
        {
            // 删不掉就覆盖解压
        }
        Directory.CreateDirectory(app);

        using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.zip"))
        {
            if (stream == null) throw new InvalidOperationException("安装包内容损坏（找不到 app.zip）");
            string zipPath = Path.Combine(RootDir(), "app.zip");
            using (FileStream file = File.Create(zipPath)) stream.CopyTo(file);
            ZipFile.ExtractToDirectory(zipPath, app);
            try { File.Delete(zipPath); } catch { }
        }
    }

    /** 第一次启动：在配置文件旁边生成模板 */
    static void EnsureConfig()
    {
        string config = ConfigPath();
        Directory.CreateDirectory(Path.GetDirectoryName(config));
        if (File.Exists(config)) return;
        string template = Path.Combine(AppDir(), "tools", "publisher", "config.example.json");
        if (File.Exists(template)) File.Copy(template, config, false);
    }

    static string FindNode()
    {
        string path = Environment.GetEnvironmentVariable("PATH");
        if (path != null)
        {
            foreach (string raw in path.Split(';'))
            {
                string dir = raw.Trim();
                if (dir.Length == 0) continue;
                try
                {
                    string candidate = Path.Combine(dir, "node.exe");
                    if (File.Exists(candidate)) return candidate;
                }
                catch { }
            }
        }

        string[] common = new string[]
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe")
        };
        foreach (string item in common)
        {
            if (File.Exists(item)) return item;
        }
        return null;
    }

    /** 轮询地址文件；顺便盯着 node 进程别提前挂掉 */
    static string WaitForUrl(string urlFile, Process child, int timeoutMs)
    {
        int waited = 0;
        while (waited < timeoutMs)
        {
            try
            {
                if (File.Exists(urlFile))
                {
                    string text = File.ReadAllText(urlFile).Trim();
                    if (text.Length > 0) return text;
                }
            }
            catch { }
            if (child != null && child.HasExited) return null;
            Thread.Sleep(100);
            waited += 100;
        }
        return null;
    }

    static void OpenUrl(string url, bool waitForServer)
    {
        if (waitForServer)
        {
            // 服务刚起来，稍等一下再开浏览器，避免白屏
            Thread.Sleep(200);
        }
        if (Environment.GetEnvironmentVariable("PUBLISHER_LAUNCHER_NO_BROWSER") == "1") return;
        ProcessStartInfo info = new ProcessStartInfo(url);
        info.UseShellExecute = true;
        Process.Start(info);
    }

    static string Quote(string value)
    {
        return "\"" + value.Replace("\"", "\\\"") + "\"";
    }
}
