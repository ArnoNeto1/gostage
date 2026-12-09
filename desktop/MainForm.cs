using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;
using GoStage.Desktop.Beats;
using GoStage.Desktop.Midi;
using GoStage.Desktop.Projector;
using GoStage.Desktop.Remote;
using GoStage.Desktop.Separation;

namespace GoStage.Desktop;

/// <summary>
/// Janela do GoStage. A interface (pasta web\) roda no WebView2, servida como
/// https://stagecue.example/: endereço fixo e seguro, com Web Audio, escolha de saída e IndexedDB.
/// </summary>
internal sealed class MainForm : Form
{
    /// <summary>
    /// Nunca mude: os eventos e áudios guardados (IndexedDB) ficam presos a este endereço. É interno e
    /// continua o mesmo de quando o app se chamava StageCue.
    /// </summary>
    private const string Host = "stagecue.example";
    private const string Origin = "https://" + Host + "/";

    /// <summary>Endereço dos vídeos do telão (pasta midia). Interno, como o de cima: a página usa exatamente este.</summary>
    private const string MediaHost = "midia.stagecue.example";

    /// <summary>Mensagens do telão: vídeos (MediaBridge) e, depois, a janela do telão. Interno: não muda.</summary>
    private const string ProjectorPrefix = "stagecue:projector:";

    private const uint EsContinuous = 0x80000000;
    private const uint EsSystemRequired = 0x00000001;
    private const uint EsDisplayRequired = 0x00000002;

    private static readonly Color Background = Color.FromArgb(11, 14, 20);

    /// <summary>Itens que ficam no menu do botão direito: só edição de texto.</summary>
    private static readonly HashSet<string> EditMenuItems = new(StringComparer.Ordinal)
    {
        "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "undo", "redo", "emoji",
    };

    private sealed record CloseState(bool Playing, bool Separating);

    private readonly SeparationBridge _separation;
    private readonly BeatBridge _beats;
    private readonly RemoteBridge _remote;
    private readonly MidiBridge _midi;
    private readonly MediaBridge _media;
    private readonly ProjectorWindows _screens;
    private readonly ProjectorBridge _projector;
    private WebView2 _web;
    /// <summary>Ambiente do WebView2, guardado para a janela do telão nascer nele (a página alcança a dela).</summary>
    private CoreWebView2Environment? _environment;
    private TaskCompletionSource<CloseState>? _closeAnswer;
    private bool _closeAllowed;

    public MainForm()
    {
        Text = "GoStage";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Background;
        MinimumSize = new Size(1024, 680);
        StartPosition = FormStartPosition.CenterScreen;
        WindowState = FormWindowState.Maximized;
        _web = CreateWebView();
        Controls.Add(_web);
        _separation = new SeparationBridge(this, () => _web.CoreWebView2);
        // A análise das batidas não começa enquanto a separação de voz estiver ocupada.
        _beats = new BeatBridge(this, () => _web.CoreWebView2, () => _separation.Busy);
        _remote = new RemoteBridge(new RemotePage(this), Program.RemoteSettingsPath(),
            Path.Combine(AppContext.BaseDirectory, "web"), () => DateTime.UtcNow);
        // Controladoras MIDI: lidas aqui pela winmm, porque o WebView2 nega o Web MIDI à página.
        _midi = new MidiBridge(new WinMidi(), new RemotePage(this), () => !IsDisposed && IsHandleCreated);
        _media = new MediaBridge(new MediaStore(Program.MediaFolder(), FreeBytes, () => DateTime.UtcNow), new RemotePage(this));
        _screens = new ProjectorWindows(this, new RemotePage(this), Origin, Host,
            Path.Combine(AppContext.BaseDirectory, "web"), LockSettings);
        _projector = new ProjectorBridge(_screens);
    }

    /// <summary>A página vista pelo controle do celular e pela ponte MIDI: tudo vai para a thread da janela.</summary>
    private sealed class RemotePage : IRemotePage, IMidiPage, IProjectorPage
    {
        private readonly MainForm _form;

        public RemotePage(MainForm form) => _form = form;

        public void Invoke(Action action)
        {
            if (_form.IsDisposed || !_form.IsHandleCreated) return;
            try
            {
                _form.BeginInvoke(action);
            }
            catch (InvalidOperationException)
            {
                // Janela fechando: ninguém mais recebe.
            }
        }

        public void Post(string json)
        {
            try
            {
                _form._web.CoreWebView2?.PostWebMessageAsJson(json);
            }
            catch (Exception e) when (e is InvalidOperationException or COMException or ObjectDisposedException)
            {
                // Página trocando ou motor caindo: o celular recebe "Reconectando…" pelo PageReloading.
            }
        }
    }

    [DllImport("kernel32.dll")]
    private static extern uint SetThreadExecutionState(uint flags);

    /// <summary>Espaço livre no disco da pasta (para a folga de 1 GB ao copiar um vídeo).</summary>
    private static long FreeBytes(string folder) =>
        new DriveInfo(Path.GetPathRoot(Path.GetFullPath(folder))!).AvailableFreeSpace;

    private static WebView2 CreateWebView() => new() { Dock = DockStyle.Fill, DefaultBackgroundColor = Background };

    /// <summary>Outra tentativa de abrir o GoStage: traz esta janela para a frente.</summary>
    public void BringToFrontFromSecondLaunch()
    {
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Maximized;
        Activate();
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        // Tela e computador acordados enquanto o GoStage estiver aberto: nada de descanso de tela no meio do evento.
        SetThreadExecutionState(EsContinuous | EsSystemRequired | EsDisplayRequired);
        // O controle pelo celular só sobe sozinho se o operador o deixou ligado.
        _remote.Open();
        _midi.Start();
        SystemEvents.DisplaySettingsChanged += OnDisplaySettingsChanged;
        _ = StartAsync();
    }

    /// <summary>Monitor ligado, desligado ou trocado: a ponte do telão vê se o dele sumiu ou voltou.</summary>
    private void OnDisplaySettingsChanged(object? sender, EventArgs e)
    {
        if (IsDisposed || !IsHandleCreated) return;
        try
        {
            BeginInvoke(new Action(_projector.DisplayChanged));
        }
        catch (InvalidOperationException)
        {
            // Janela fechando.
        }
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        SystemEvents.DisplaySettingsChanged -= OnDisplaySettingsChanged;
        _screens.CloseWindow();
        _midi.Stop();
        _media.CancelAll();
        _remote.Dispose();
        _separation.CancelAll();
        _beats.CancelAll();
        _separation.WaitForStop(TimeSpan.FromSeconds(2));
        _beats.WaitForStop(TimeSpan.FromSeconds(2));
        SetThreadExecutionState(EsContinuous);
        base.OnFormClosed(e);
    }

    private async Task StartAsync()
    {
        try
        {
            var dataFolder = Program.DataFolder();
            // Menus e mensagens do próprio motor (WebView2) em português.
            var options = new CoreWebView2EnvironmentOptions { Language = "pt-BR" };
            var environment = await CoreWebView2Environment.CreateAsync(null, dataFolder, options);
            await _web.EnsureCoreWebView2Async(environment);
            _environment = environment;
        }
        catch (WebView2RuntimeNotFoundException)
        {
            Fail("O GoStage precisa do Microsoft Edge WebView2, que vem com o Windows 10 e 11 atualizados.\n\n" +
                 "Instale o \"WebView2 Runtime\" pelo site da Microsoft e abra o GoStage de novo.");
            return;
        }
        catch (Exception ex)
        {
            Fail($"Não foi possível abrir a interface do GoStage.\n\n{ex.Message}");
            return;
        }
        Configure(_web.CoreWebView2);
        _web.CoreWebView2.Navigate(Origin + "index.html");
    }

    private void Configure(CoreWebView2 core)
    {
        LockSettings(core.Settings);

        core.SetVirtualHostNameToFolderMapping(
            Host, Path.Combine(AppContext.BaseDirectory, "web"), CoreWebView2HostResourceAccessKind.Deny);
        // Vídeos do telão: a página os lê (com CORS, para o som passar pelo Web Audio) e nada mais.
        core.SetVirtualHostNameToFolderMapping(
            MediaHost, Program.MediaFolder(), CoreWebView2HostResourceAccessKind.Allow);
        // A janela só mostra o GoStage: link externo ou arquivo solto fora das áreas de soltar não navega.
        core.NavigationStarting += (_, e) =>
        {
            if (!e.Uri.StartsWith(Origin, StringComparison.OrdinalIgnoreCase))
            {
                e.Cancel = true;
                return;
            }
            // A página vai ser trocada: ninguém espera mais a separação nem a análise das batidas.
            _separation.CancelAll();
            _beats.CancelAll();
            _remote.PageReloading();
            _midi.PageReloading();
            _media.PageReloading();
            _projector.PageReloading();
        };
        core.NewWindowRequested += OnNewWindowRequested;
        core.PermissionRequested += OnPermissionRequested;
        core.ContextMenuRequested += OnContextMenuRequested;
        core.WebMessageReceived += OnWebMessageReceived;
        core.ProcessFailed += OnProcessFailed;
    }

    /// <summary>Travas do motor, iguais na janela principal e na do telão.</summary>
    private static void LockSettings(CoreWebView2Settings settings)
    {
        // Nada de recarregar (F5), imprimir, buscar ou dar zoom sem querer no meio do evento.
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.IsZoomControlEnabled = false;
        settings.IsPinchZoomEnabled = false;
        settings.IsSwipeNavigationEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.IsGeneralAutofillEnabled = false;
        settings.IsPasswordAutosaveEnabled = false;
        settings.AreHostObjectsAllowed = false;
        // Ferramentas do desenvolvedor só para quem desenvolve; o nome da variável é interno (o de sempre).
        settings.AreDevToolsEnabled = Environment.GetEnvironmentVariable("STAGECUE_DEVTOOLS") == "1";
    }

    /// <summary>
    /// Janela nova: só a do telão (projector.html), aberta pela página no monitor que ela acabou de escolher
    /// ("target"). Qualquer outra é bloqueada.
    /// </summary>
    private async void OnNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs e)
    {
        var environment = _environment;
        if (e.Uri != _screens.PageUri || environment is null)
        {
            e.Handled = true;
            return;
        }
        var deferral = e.GetDeferral();
        try
        {
            // Janela fechada antes de ficar pronta, motor caindo ou qualquer outra falha: nada escapa deste
            // async void (a caixa de exceção do .NET apareceria por cima do app); a página vê a janela fechada.
            var core = await NewWindowGuard.OpenAsync(() => _screens.Open(environment, _projector.TargetId),
                _screens.CloseWindow, LogProjectorError);
            if (core is not null) e.NewWindow = core;
        }
        catch (Exception ex)
        {
            LogProjectorError(ex);
            try
            {
                _screens.CloseWindow();
            }
            catch (Exception closeError)
            {
                LogProjectorError(closeError);
            }
        }
        finally
        {
            try
            {
                e.Handled = true;
                deferral.Complete();
            }
            catch (Exception ex)
            {
                LogProjectorError(ex);
            }
        }
    }

    private static void LogProjectorError(Exception ex) =>
        System.Diagnostics.Trace.WriteLine($"[GoStage] telão: {ex.GetType().Name}: {ex.Message}");

    private static void OnPermissionRequested(object? sender, CoreWebView2PermissionRequestedEventArgs e)
    {
        var own = e.Uri.StartsWith(Origin, StringComparison.OrdinalIgnoreCase);
        // Microfone: entradas ao vivo (microfone, violão) e os nomes das saídas de som, que o Windows
        // só revela com ele (assim o "Padrão do sistema" fixa o aparelho real). Nada é gravado.
        // Arquivos: salvar o backup onde o operador escolher.
        e.State = own && e.PermissionKind is CoreWebView2PermissionKind.Microphone
                or CoreWebView2PermissionKind.FileReadWrite
                or CoreWebView2PermissionKind.Autoplay
            ? CoreWebView2PermissionState.Allow
            : CoreWebView2PermissionState.Deny;
    }

    private static void OnContextMenuRequested(object? sender, CoreWebView2ContextMenuRequestedEventArgs e)
    {
        // Botão direito: só edição de texto (sem "Recarregar", "Voltar", "Imprimir"...).
        var items = e.MenuItems;
        for (var i = items.Count - 1; i >= 0; i--)
        {
            if (!EditMenuItems.Contains(items[i].Name)) items.RemoveAt(i);
        }
        if (items.Count == 0) e.Handled = true;
    }

    private void OnWebMessageReceived(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (!e.Source.StartsWith(Origin, StringComparison.OrdinalIgnoreCase)) return;
        try
        {
            using var message = JsonDocument.Parse(e.WebMessageAsJson);
            var root = message.RootElement;
            if (root.ValueKind != JsonValueKind.Object) return;
            if (!root.TryGetProperty("type", out var typeValue) || typeValue.ValueKind != JsonValueKind.String) return;
            var type = typeValue.GetString() ?? "";
            if (type.StartsWith(SeparationBridge.Prefix, StringComparison.Ordinal))
            {
                if (sender is CoreWebView2 core) _separation.Handle(core, root, type);
                return;
            }
            if (type.StartsWith(BeatBridge.Prefix, StringComparison.Ordinal))
            {
                if (sender is CoreWebView2 core) _beats.Handle(core, root, type);
                return;
            }
            if (type.StartsWith(RemoteBridge.Prefix, StringComparison.Ordinal))
            {
                _remote.HandlePageMessage(type, root);
                return;
            }
            if (type.StartsWith(MidiBridge.Prefix, StringComparison.Ordinal))
            {
                _midi.HandlePageMessage(type);
                return;
            }
            if (type.StartsWith(ProjectorPrefix, StringComparison.Ordinal))
            {
                HandleProjectorMessage(e, type, root);
                return;
            }
            // O prefixo "stagecue:" das mensagens é interno (a página manda exatamente isto): não muda.
            if (type != "stagecue:close-state") return;
            _closeAnswer?.TrySetResult(new CloseState(IsTrue(root, "playing"), IsTrue(root, "separating")));
        }
        catch (JsonException)
        {
            // Mensagem fora do formato: ignora.
        }
    }

    /// <summary>Um ponto só para as mensagens do telão: cada verbo vai para a ponte que o conhece.</summary>
    private void HandleProjectorMessage(CoreWebView2WebMessageReceivedEventArgs e, string type, JsonElement root)
    {
        if (MediaBridge.Handles(type))
        {
            var file = type == MediaBridge.ImportType ? MediaBridge.AttachedFilePath(e) : null;
            _ = _media.Handle(type, root, file);
        }
        else if (ProjectorBridge.Handles(type))
        {
            _projector.HandlePageMessage(type, root);
        }
    }

    private static bool IsTrue(JsonElement root, string name) =>
        root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.True;

    private void OnProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs e)
    {
        if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.RenderProcessExited
            or CoreWebView2ProcessFailedKind.BrowserProcessExited)
        {
            // A página que pediu a separação ou a análise das batidas não existe mais.
            _separation.CancelAll();
            _beats.CancelAll();
            _remote.PageReloading();
            _midi.PageReloading();
            _media.PageReloading();
            _projector.PageReloading();
        }
        switch (e.ProcessFailedKind)
        {
            case CoreWebView2ProcessFailedKind.RenderProcessExited:
                // A interface caiu: recarrega. O evento aberto volta do disco.
                _web.CoreWebView2?.Reload();
                break;
            case CoreWebView2ProcessFailedKind.BrowserProcessExited:
                // O motor inteiro parou: recria a área da interface.
                BeginInvoke(new Action(RecreateWebView));
                break;
        }
    }

    private void RecreateWebView()
    {
        // Os processos novos do WebView2 (onde o som toca) herdam a prioridade deste ao nascer: nunca a
        // prioridade baixa de uma separação ou análise das batidas que ainda esteja parando.
        SystemResources.EnsureNormalPriority();
        Controls.Remove(_web);
        _web.Dispose();
        _web = CreateWebView();
        Controls.Add(_web);
        _ = StartAsync();
    }

    /// <summary>
    /// Fechar a janela: a página grava o que estiver pendente e diz se há som tocando ou separação de
    /// voz em andamento; nesses casos o operador confirma antes. Sem resposta em 3 s
    /// (página travada), fecha — mas uma separação rodando aqui ainda pede confirmação.
    /// </summary>
    protected override async void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (e.Cancel || _closeAllowed) return;
        if (e.CloseReason is CloseReason.WindowsShutDown or CloseReason.TaskManagerClosing) return;
        var core = _web.CoreWebView2;
        if (core is null) return;
        e.Cancel = true;
        if (_closeAnswer is not null) return;

        var answer = new TaskCompletionSource<CloseState>();
        _closeAnswer = answer;
        core.PostWebMessageAsString("stagecue:closing"); // texto interno: a página espera exatamente este
        var finished = await Task.WhenAny(answer.Task, Task.Delay(3000));
        _closeAnswer = null;
        var state = finished == answer.Task ? await answer.Task : null;

        var separating = _separation.Busy || state?.Separating == true;
        if (state?.Playing == true || separating)
        {
            var text = state?.Playing == true
                ? "Tem som tocando. Fechar o GoStage agora corta o som.\n\nFechar mesmo assim?"
                : "A separação de voz está em andamento. Fechar agora cancela a separação.\n\nFechar mesmo assim?";
            var choice = MessageBox.Show(this, text, "GoStage", MessageBoxButtons.YesNo, MessageBoxIcon.Warning,
                MessageBoxDefaultButton.Button2);
            if (choice != DialogResult.Yes) return;
        }
        _closeAllowed = true;
        Close();
    }

    private void Fail(string message)
    {
        MessageBox.Show(this, message, "GoStage", MessageBoxButtons.OK, MessageBoxIcon.Error);
        _closeAllowed = true;
        Close();
    }
}
