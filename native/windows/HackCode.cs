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
        string runtime = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "HackCode", "runtime", "1.0.4443.33");
        Directory.CreateDirectory(runtime);
        Assembly own = Assembly.GetExecutingAssembly();
        string loader = Path.Combine(runtime, "WebView2Loader.dll");
        if (!File.Exists(loader))
        {
            using (Stream source = own.GetManifestResourceStream("WebView2Loader.dll"))
            using (FileStream target = File.Open(loader, FileMode.CreateNew))
                source.CopyTo(target);
        }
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
    private const string Home = "https://hack-code.hc50.hackclub.app/editor/?app=1";
    private readonly Microsoft.Web.WebView2.WinForms.WebView2 view =
        new Microsoft.Web.WebView2.WinForms.WebView2();

    public EditorWindow()
    {
        Text = "Hack Code";
        BackColor = System.Drawing.Color.FromArgb(17, 18, 20);
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new System.Drawing.SizeF(96F, 96F);
        using (Stream icon = Assembly.GetExecutingAssembly().GetManifestResourceStream("HackCode.ico"))
            Icon = new System.Drawing.Icon(icon);
        Width = 1200;
        Height = 800;
        MinimumSize = new System.Drawing.Size(360, 480);
        view.Dock = DockStyle.Fill;
        view.DefaultBackgroundColor = BackColor;
        Controls.Add(view);
        Shown += StartEditor;
    }

    private async void StartEditor(object sender, EventArgs args)
    {
        try
        {
            string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "HackCode", "WebView2");
            var environment = await Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(null, profile);
            await view.EnsureCoreWebView2Async(environment);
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
