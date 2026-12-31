using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Windows.Forms;

internal static class Program
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern bool SetDllDirectory(string path);

    [STAThread]
    private static void Main()
    {
        string runtime = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "HackCode", "runtime");
        Directory.CreateDirectory(runtime);
        Assembly own = Assembly.GetExecutingAssembly();
        using (Stream source = own.GetManifestResourceStream("WebView2Loader.dll"))
        using (FileStream target = File.Create(Path.Combine(runtime, "WebView2Loader.dll")))
            source.CopyTo(target);
        SetDllDirectory(runtime);
        AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs args)
        {
            string name = new AssemblyName(args.Name).Name;
            if (name != "Microsoft.Web.WebView2.Core" && name != "Microsoft.Web.WebView2.WinForms") return null;
            using (Stream source = own.GetManifestResourceStream(name + ".dll"))
            using (MemoryStream bytes = new MemoryStream())
            {
                source.CopyTo(bytes);
                return Assembly.Load(bytes.ToArray());
            }
        };
        RunWindow();
    }

    [MethodImpl(MethodImplOptions.NoInlining)]
    private static void RunWindow()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new EditorWindow());
    }
}

internal sealed class EditorWindow : Form
{
    private const string Home = "https://hack-code.hc50.hackclub.app/";
    private readonly Microsoft.Web.WebView2.WinForms.WebView2 view =
        new Microsoft.Web.WebView2.WinForms.WebView2();

    public EditorWindow()
    {
        Text = "Hack Code";
        Width = 1200;
        Height = 800;
        MinimumSize = new System.Drawing.Size(360, 480);
        view.Dock = DockStyle.Fill;
        Controls.Add(view);
        Shown += StartEditor;
    }

    private async void StartEditor(object sender, EventArgs args)
    {
        try
        {
            await view.EnsureCoreWebView2Async(null);
            view.Source = new Uri(Home);
        }
        catch (Exception)
        {
            MessageBox.Show("Install the Microsoft Edge WebView2 Runtime to use Hack Code.", "Hack Code");
            Process.Start(Home);
            Close();
        }
    }
}
