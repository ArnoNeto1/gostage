using System.Net;
using System.Net.NetworkInformation;
using System.Text.Json;

namespace GoStage.Desktop.Remote;

/// <summary>A página do GoStage vista pela ponte do celular. Na janela, tudo passa pela thread dela.</summary>
internal interface IRemotePage
{
    /// <summary>Roda na thread da janela, sem esperar (BeginInvoke).</summary>
    void Invoke(Action action);

    /// <summary>Manda JSON para a página. Só de dentro de <see cref="Invoke"/>.</summary>
    void Post(string json);
}

/// <summary>
/// Liga a página (mensagens "stagecue:remote:*", remoteBridge.ts) ao servidor do celular: guarda o último
/// estado e o entrega a cada celular que conecta, repassa os comandos à página (os atrasados ou com a
/// página fora do ar são recusados aqui) e devolve a resposta só ao celular que mandou. Também liga,
/// desliga e troca o código, com a escolha salva no remote.json.
/// </summary>
internal sealed class RemoteBridge : IRemoteSink, IDisposable
{
    /// <summary>Interno, não muda com o nome do app: a página (protocol.ts) usa exatamente este prefixo.</summary>
    public const string Prefix = "stagecue:remote:";

    /// <summary>Comando com mais que isto desde o toque no celular é descartado.</summary>
    private const double LateMs = 2000;

    private const int MaxIdLength = 64;
    private static readonly HashSet<string> Commands = new(StringComparer.Ordinal) { "go", "lowerRaise", "duck", "panic" };
    private static readonly HashSet<string> PageResults = new(StringComparer.Ordinal) { "ok", "refused" };

    private readonly IRemotePage _page;
    private readonly string _settingsPath;
    private readonly Func<DateTime> _clock;
    private readonly Func<IEnumerable<NicInfo>> _nics;
    private readonly int _firstPort;
    private readonly int _lastPort;
    private readonly RemoteServer _server;
    private readonly RemoteSettings _settings;
    private readonly object _gate = new();
    private bool _pageReady;
    /// <summary>
    /// Depois de PageReloading: a página velha ainda vive até descarregar e manda batimentos. Só o "hello" da página
    /// nova libera o próximo estado a marcar a página como pronta.
    /// </summary>
    private bool _awaitingHello;
    private string? _state;
    private string? _error;
    private bool _disposed;
    /// <summary>Endereços para o link, lidos ao ligar e quando a rede muda (nunca a cada status).</summary>
    private string[] _addresses = Array.Empty<string>();

    /// <summary>O que cada celular recebe ao conectar. Trocado inteiro (sem trava) para o servidor ler.</summary>
    private volatile string[] _greeting = { PageJson(false) };

    /// <param name="clock">Relógio em UTC, o mesmo da página (Date.now()).</param>
    /// <param name="nics">Placas de rede; padrão: as do computador.</param>
    /// <param name="bind">Placa onde o servidor escuta; padrão: todas.</param>
    public RemoteBridge(IRemotePage page, string settingsPath, string webRoot, Func<DateTime> clock,
        Func<IEnumerable<NicInfo>>? nics = null, IPAddress? bind = null, int firstPort = 8765, int lastPort = 8775)
    {
        _page = page;
        _settingsPath = settingsPath;
        _clock = clock;
        _nics = nics ?? NetworkAddresses.Current;
        _firstPort = firstPort;
        _lastPort = lastPort;
        _settings = RemoteSettings.Load(settingsPath);
        _server = new RemoteServer(webRoot, CurrentToken, new AttemptLimiter(clock), this, clock, bind)
        {
            Greeting = () => _greeting,
        };
        _server.ClientsChanged += OnClientsChanged;
        NetworkChange.NetworkAddressChanged += OnAddressChanged;
    }

    /// <summary>Abertura do app: se o operador deixou ligado, o servidor sobe já.</summary>
    public void Open()
    {
        RefreshAddresses();
        lock (_gate)
        {
            if (_settings.Enabled)
            {
                // remote.json mexido (ligado sem token): sem isto o QR sairia "?k=" e nada conectaria.
                if (string.IsNullOrEmpty(_settings.Token))
                {
                    _settings.Token = RemoteSettings.NewToken();
                    Save();
                }
                StartServer();
            }
        }
        PostStatus();
    }

    /// <summary>Mensagem da página (origem já conferida). Chamar na thread da janela.</summary>
    public void HandlePageMessage(string type, JsonElement root)
    {
        switch (type)
        {
            case Prefix + "hello":
                lock (_gate) _awaitingHello = false;
                PostStatus();
                break;
            case Prefix + "state":
                if (root.TryGetProperty("state", out var state) && state.ValueKind == JsonValueKind.Object) OnState(state.GetRawText());
                break;
            case Prefix + "ack":
                OnPageAck(root);
                break;
            case Prefix + "enable":
                if (root.TryGetProperty("on", out var on) && on.ValueKind is JsonValueKind.True or JsonValueKind.False)
                    SetEnabled(on.GetBoolean());
                break;
            case Prefix + "rotate":
                Rotate();
                break;
        }
    }

    /// <summary>A página vai recarregar (ou o motor caiu): os celulares mostram "Reconectando…".</summary>
    public void PageReloading()
    {
        lock (_gate)
        {
            _pageReady = false;
            _awaitingHello = true;
            UpdateGreeting();
        }
        _server.Broadcast(PageJson(false));
    }

    /// <summary>Comando do celular (thread do servidor). A decisão é tomada na thread da janela, na hora de repassar.</summary>
    public void Command(string cmd, string id, long at)
    {
        _page.Invoke(() =>
        {
            if (NowMs() - at > LateMs)
            {
                Ack(id, "late");
                return;
            }
            bool ready;
            lock (_gate) ready = _pageReady && !_disposed;
            if (!ready)
            {
                Ack(id, "unavailable");
                return;
            }
            if (!Commands.Contains(cmd))
            {
                Ack(id, "refused");
                return;
            }
            _page.Post(JsonSerializer.Serialize(new { type = Prefix + "command", cmd, id }));
        });
    }

    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
        }
        NetworkChange.NetworkAddressChanged -= OnAddressChanged;
        _server.ClientsChanged -= OnClientsChanged;
        _server.Stop();
    }

    private void OnState(string stateJson)
    {
        var message = $"{{\"t\":\"state\",\"s\":{stateJson}}}";
        bool becameReady;
        lock (_gate)
        {
            // Estado da página que está saindo: ignorado até a nova dizer "hello".
            if (_awaitingHello) return;
            becameReady = !_pageReady;
            _pageReady = true;
            _state = message;
            UpdateGreeting();
        }
        if (becameReady) _server.Broadcast(PageJson(true));
        _server.Broadcast(message);
    }

    private void OnPageAck(JsonElement root)
    {
        if (!root.TryGetProperty("id", out var idValue) || idValue.ValueKind != JsonValueKind.String) return;
        if (!root.TryGetProperty("result", out var resultValue) || resultValue.ValueKind != JsonValueKind.String) return;
        var id = idValue.GetString()!;
        var result = resultValue.GetString()!;
        if (id.Length > MaxIdLength || !PageResults.Contains(result)) return;
        Ack(id, result);
    }

    private void Ack(string id, string result) =>
        _server.Reply(id, JsonSerializer.Serialize(new { t = "ack", id, result }));

    private void SetEnabled(bool on)
    {
        if (on) RefreshAddresses();
        lock (_gate)
        {
            if (on)
            {
                if (string.IsNullOrEmpty(_settings.Token)) _settings.Token = RemoteSettings.NewToken();
                _settings.Enabled = true;
                Save();
                StartServer();
            }
            else
            {
                _settings.Enabled = false;
                Save();
                _server.Stop();
                _error = null;
            }
        }
        PostStatus();
    }

    private void Rotate()
    {
        lock (_gate)
        {
            _settings.Token = RemoteSettings.NewToken();
            Save();
        }
        _server.DropAll();
        PostStatus();
    }

    /// <summary>
    /// Com a trava. Tenta primeiro a porta da última vez (o QR não muda ao desligar e ligar nem ao reabrir) e
    /// salva a que pegou. Falha (portas ocupadas) fica em <see cref="_error"/> para a janela mostrar.
    /// </summary>
    private void StartServer()
    {
        try
        {
            int port = _server.Start(_firstPort, _lastPort, _settings.Port);
            if (port != _settings.Port)
            {
                _settings.Port = port;
                Save();
            }
            _error = null;
        }
        catch (RemoteStartException e)
        {
            _error = e.Message;
        }
    }

    /// <summary>Com a trava. Falha ao gravar não impede o uso agora; só não lembra ao reabrir.</summary>
    private void Save()
    {
        try
        {
            var folder = Path.GetDirectoryName(_settingsPath);
            if (!string.IsNullOrEmpty(folder)) Directory.CreateDirectory(folder);
            _settings.Save(_settingsPath);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
        }
    }

    /// <summary>Com a trava.</summary>
    private void UpdateGreeting() =>
        _greeting = _state is null ? new[] { PageJson(_pageReady) } : new[] { PageJson(_pageReady), _state };

    private string CurrentToken()
    {
        lock (_gate) return _settings.Token;
    }

    private void OnClientsChanged()
    {
        lock (_gate)
        {
            if (!_settings.EverConnected && _server.Clients > 0)
            {
                _settings.EverConnected = true;
                Save();
            }
        }
        PostStatus();
    }

    private void OnAddressChanged(object? sender, EventArgs e)
    {
        RefreshAddresses();
        PostStatus();
    }

    /// <summary>Lê as placas de rede (pode levar alguns milissegundos).</summary>
    private void RefreshAddresses()
    {
        var addresses = NetworkAddresses.Choose(_nics()).Select(a => a.ToString()).ToArray();
        lock (_gate) _addresses = addresses;
    }

    /// <summary>Manda o status à página (enabled, url, urls, addresses, port, clients, everConnected, error).</summary>
    private void PostStatus() => _page.Invoke(() => _page.Post(StatusJson()));

    private string StatusJson()
    {
        lock (_gate)
        {
            var addresses = _addresses;
            bool running = _server.Running && !_disposed;
            int port = _server.Port;
            // O link completo de cada endereço (com o código): o primeiro vai no QR, os outros na lista da janela.
            var urls = running ? addresses.Select(a => $"http://{a}:{port}/?k={_settings.Token}").ToArray() : Array.Empty<string>();
            return JsonSerializer.Serialize(new
            {
                type = Prefix + "status",
                enabled = _settings.Enabled,
                url = urls.Length > 0 ? urls[0] : null,
                urls,
                addresses = running ? addresses : Array.Empty<string>(),
                port = running ? port : (int?)null,
                clients = _server.Clients,
                everConnected = _settings.EverConnected,
                error = _error,
            });
        }
    }

    private long NowMs() => (long)(_clock() - DateTime.UnixEpoch).TotalMilliseconds;

    private static string PageJson(bool ok) => ok ? "{\"t\":\"page\",\"ok\":true}" : "{\"t\":\"page\",\"ok\":false}";
}
