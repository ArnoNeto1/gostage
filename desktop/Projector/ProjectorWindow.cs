using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace GoStage.Desktop.Projector;

/// <summary>
/// A janela do telão: a página projector.html, aberta pela principal (<c>window.open</c>) e posta pelo app no
/// monitor escolhido. Em outro monitor: sem borda, tela cheia, sempre por cima e sem nunca tomar o foco
/// (teclado, celular e controladora continuam no GoStage). No monitor do próprio GoStage (ensaio só com o
/// notebook): janela comum de 1/4 da tela, no canto de baixo à direita (nunca no meio do app), que dá para
/// mover e fechar.
/// </summary>
internal sealed class ProjectorWindow : Form
{
    private const int WsExTopmost = 0x00000008;
    private const int WsExNoActivate = 0x08000000;

    private readonly bool _fullScreen;

    public ProjectorWindow(Screen target, bool fullScreen, Icon? icon)
    {
        _fullScreen = fullScreen;
        Text = "GoStage · Telão";
        Icon = icon;
        BackColor = Color.Black;
        StartPosition = FormStartPosition.Manual;
        if (fullScreen)
        {
            FormBorderStyle = FormBorderStyle.None;
            Bounds = target.Bounds;
            TopMost = true;
            ShowInTaskbar = false;
        }
        else
        {
            Bounds = WindowedBounds(target.WorkingArea);
        }
        Web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.Black };
        Controls.Add(Web);
    }

    public WebView2 Web { get; }

    /// <summary>Margem da janela de 1/4 até a borda da área de trabalho (px).</summary>
    private const int WindowedMargin = 16;

    /// <summary>
    /// A janela de 1/4 no monitor do GoStage: o quarto de baixo à direita da área de trabalho, com 16 px de
    /// margem em volta. Nunca cobre o centro da tela, onde está a lista e o TOCAR.
    /// </summary>
    internal static Rectangle WindowedBounds(Rectangle area)
    {
        var left = area.X + area.Width / 2 + WindowedMargin;
        var top = area.Y + area.Height / 2 + WindowedMargin;
        return new Rectangle(left, top, area.Right - WindowedMargin - left, area.Bottom - WindowedMargin - top);
    }

    /// <summary>Aparece sem tirar o foco da janela do GoStage.</summary>
    protected override bool ShowWithoutActivation => true;

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            // Tela cheia no projetor: nunca ativa, nem com clique (o foco fica no GoStage).
            if (_fullScreen) cp.ExStyle |= WsExTopmost | WsExNoActivate;
            return cp;
        }
    }
}

/// <summary>Cria, posiciona e fecha a janela do telão; os monitores para a ponte (<see cref="ProjectorBridge"/>).</summary>
internal sealed class ProjectorWindows : IProjectorHost
{
    private readonly Form _app;
    private readonly IProjectorPage _page;
    private readonly string _origin;
    private readonly string _host;
    private readonly string _webFolder;
    private readonly Action<CoreWebView2Settings> _lockSettings;
    private ProjectorWindow? _window;

    /// <param name="lockSettings">As mesmas travas da janela principal (sem atalhos do navegador, zoom etc.).</param>
    public ProjectorWindows(Form app, IProjectorPage page, string origin, string host, string webFolder,
        Action<CoreWebView2Settings> lockSettings)
    {
        _app = app;
        _page = page;
        _origin = origin;
        _host = host;
        _webFolder = webFolder;
        _lockSettings = lockSettings;
    }

    /// <summary>Endereço da única página que pode abrir uma janela nova.</summary>
    public string PageUri => _origin + "projector.html";

    public IReadOnlyList<ScreenInfo> Screens() => ScreenInfo.Current(Screen.FromControl(_app));

    public void Post(string json) => _page.Post(json);

    public bool WindowOpen => _window is { IsDisposed: false };

    public void CloseWindow()
    {
        var window = _window;
        _window = null;
        if (window is { IsDisposed: false }) window.Close();
    }

    /// <summary>
    /// Abre a janela no monitor <paramref name="targetId"/> (sumido ou nenhum: no do GoStage) e devolve o
    /// motor dela, para o <c>NewWindowRequested</c> da principal (mesmo ambiente: a página principal alcança a do telão).
    /// </summary>
    public async Task<CoreWebView2> Open(CoreWebView2Environment environment, string? targetId)
    {
        CloseWindow();
        var appScreen = Screen.FromControl(_app);
        var target = Screen.AllScreens.FirstOrDefault(s => s.DeviceName == targetId) ?? appScreen;
        var window = new ProjectorWindow(target, target.DeviceName != appScreen.DeviceName, _app.Icon);
        _window = window;
        window.FormClosed += (_, _) =>
        {
            if (_window == window) _window = null;
        };
        window.Show();
        await window.Web.EnsureCoreWebView2Async(environment);
        var core = window.Web.CoreWebView2;
        Configure(core, window);
        return core;
    }

    private void Configure(CoreWebView2 core, ProjectorWindow window)
    {
        _lockSettings(core.Settings);
        core.SetVirtualHostNameToFolderMapping(_host, _webFolder, CoreWebView2HostResourceAccessKind.Deny);
        // Só a página do telão: nada de navegar para fora, abrir outra janela, menu, microfone etc.
        core.NavigationStarting += (_, e) =>
        {
            if (!e.Uri.StartsWith(_origin, StringComparison.OrdinalIgnoreCase)) e.Cancel = true;
        };
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.ContextMenuRequested += (_, e) => e.Handled = true;
        core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
        // window.close() da página principal fecha a janela.
        core.WindowCloseRequested += (_, _) =>
        {
            if (!window.IsDisposed) window.Close();
        };
    }
}
