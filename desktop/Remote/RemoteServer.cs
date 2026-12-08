using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;

namespace GoStage.Desktop.Remote;

/// <summary>Quem recebe os comandos do celular. Chamado fora da thread da janela.</summary>
internal interface IRemoteSink
{
    /// <param name="at">Instante do toque, em ms desde 1970 no relógio do notebook (estimado pelo celular).</param>
    void Command(string cmd, string id, long at);
}

/// <summary>O servidor do celular não conseguiu abrir nenhuma porta. A mensagem é para o operador.</summary>
internal sealed class RemoteStartException : Exception
{
    public RemoteStartException(string message) : base(message) { }
}

/// <summary>
/// Servidor do controle pelo celular: HTTP mínimo e WebSocket sobre um <see cref="TcpListener"/> próprio
/// (HttpListener em todas as placas pediria administrador). Uma conexão por pedido HTTP, uma Task por
/// conexão, no máximo <see cref="MaxClients"/> celulares. Nada aqui toca a janela.
/// </summary>
internal sealed class RemoteServer
{
    public const int MaxClients = 8;

    /// <summary>Conexões abertas ao mesmo tempo (página, assets e WebSockets): acima disto, recusa na hora.</summary>
    private const int MaxConnections = 32;

    private const int MaxPending = 256;
    private const int MaxIdLength = 64;
    private static readonly TimeSpan PendingTtl = TimeSpan.FromSeconds(30);

    private readonly string _webRoot;
    private readonly Func<string> _token;
    private readonly AttemptLimiter _limiter;
    private readonly IRemoteSink _sink;
    private readonly Func<DateTime> _clock;
    private readonly IPAddress _bind;
    private readonly object _lock = new();
    private readonly List<RemoteConnection> _clients = new();
    /// <summary>Comando esperando a resposta da página: id → celular que mandou.</summary>
    private readonly Dictionary<string, (RemoteConnection Conn, DateTime At)> _pending = new(StringComparer.Ordinal);
    private TcpListener? _listener;
    private CancellationTokenSource? _cts;
    private int _connections;

    /// <param name="token">Lido a cada pedido: trocar o código vale na hora.</param>
    /// <param name="clock">Relógio em UTC (a hora do "pong" e a idade dos comandos).</param>
    /// <param name="bind">Placa onde escutar; padrão: todas (0.0.0.0). Os testes usam 127.0.0.1.</param>
    public RemoteServer(string webRoot, Func<string> token, AttemptLimiter limiter, IRemoteSink sink, Func<DateTime> clock,
        IPAddress? bind = null)
    {
        _webRoot = webRoot;
        _token = token;
        _limiter = limiter;
        _sink = sink;
        _clock = clock;
        _bind = bind ?? IPAddress.Any;
    }

    /// <summary>Mudou o número de celulares conectados. Disparado fora da thread da janela.</summary>
    public event Action? ClientsChanged;

    /// <summary>
    /// Mensagens para cada celular que acaba de conectar (o último estado). Chamado fora da UI e com a
    /// trava do servidor: não pode travar nem chamar o servidor.
    /// </summary>
    public Func<IReadOnlyList<string>>? Greeting { get; set; }

    public int Port { get; private set; }

    public bool Running { get { lock (_lock) return _listener is not null; } }

    public int Clients { get { lock (_lock) return _clients.Count; } }

    /// <summary>
    /// Escuta na porta <paramref name="preferred"/> (a da última vez, se estiver no intervalo) ou na primeira
    /// livre do intervalo, e devolve a porta (a mesma, se já estiver rodando). Qualquer falha ao abrir vira
    /// <see cref="RemoteStartException"/>: nada daqui sobe cru até a janela.
    /// </summary>
    public int Start(int firstPort = 8765, int lastPort = 8775, int preferred = 0)
    {
        lock (_lock)
        {
            if (_listener is not null) return Port;
            var ports = Enumerable.Range(firstPort, Math.Max(0, lastPort - firstPort + 1));
            if (preferred >= firstPort && preferred <= lastPort) ports = ports.Where(p => p != preferred).Prepend(preferred);
            foreach (int port in ports)
            {
                TcpListener? listener = null;
                try
                {
                    listener = new TcpListener(_bind, port);
                    // Ninguém mais pode escutar na mesma porta e roubar as conexões. No Windows isto não impede
                    // religar logo depois de parar: conexões em TIME_WAIT não seguram a porta (conferido em teste).
                    listener.Server.ExclusiveAddressUse = true;
                    listener.Start(16);
                }
                catch (Exception)
                {
                    // Porta ocupada (SocketException) ou inválida (ArgumentOutOfRangeException): tenta a próxima.
                    listener?.Stop();
                    continue;
                }
                var cts = new CancellationTokenSource();
                _listener = listener;
                _cts = cts;
                Port = port;
                _ = AcceptLoopAsync(listener, cts.Token);
                return port;
            }
        }
        throw new RemoteStartException(
            $"Não foi possível ligar o controle pelo celular: as portas {firstPort} a {lastPort} estão ocupadas por outro programa. " +
            "Feche o outro programa e tente de novo.");
    }

    /// <summary>Para de escutar e derruba todos os celulares.</summary>
    public void Stop()
    {
        TcpListener listener;
        CancellationTokenSource cts;
        List<RemoteConnection> clients;
        lock (_lock)
        {
            if (_listener is null) return;
            listener = _listener;
            cts = _cts!;
            _listener = null;
            _cts = null;
            Port = 0;
            clients = _clients.ToList();
            _pending.Clear();
        }
        // Fora da trava: cancelar pode rodar na hora o fim das conexões, que também usa a trava.
        cts.Cancel();
        listener.Stop();
        foreach (var c in clients) c.Close();
        cts.Dispose();
    }

    /// <summary>Envia o texto a todos os celulares conectados.</summary>
    public void Broadcast(string json)
    {
        var frame = WebSocketFrames.EncodeText(json);
        List<RemoteConnection> open;
        lock (_lock) open = _clients.Where(c => c.Open).ToList();
        foreach (var c in open) _ = c.SendAsync(frame);
    }

    /// <summary>Responde ao celular que mandou o comando <paramref name="id"/> (uma vez só).</summary>
    public void Reply(string id, string json)
    {
        RemoteConnection conn;
        lock (_lock)
        {
            if (!_pending.Remove(id, out var p)) return;
            conn = p.Conn;
        }
        _ = conn.SendAsync(WebSocketFrames.EncodeText(json));
    }

    /// <summary>Derruba todos os celulares (código trocado); o servidor continua escutando.</summary>
    public void DropAll()
    {
        List<RemoteConnection> open, opening;
        lock (_lock)
        {
            open = _clients.Where(c => c.Open).ToList();
            opening = _clients.Where(c => !c.Open).ToList();
        }
        foreach (var c in open) _ = c.DropAsync();
        foreach (var c in opening) c.Close();
    }

    /// <summary>Pausa depois de <paramref name="errors"/> erros seguidos no accept: 100 ms, dobrando, até 1 s.</summary>
    internal static TimeSpan AcceptRetryDelay(int errors) =>
        TimeSpan.FromMilliseconds(Math.Min(1000, 100 * Math.Pow(2, Math.Clamp(errors, 1, 11) - 1)));

    private async Task AcceptLoopAsync(TcpListener listener, CancellationToken ct)
    {
        int errors = 0;
        while (!ct.IsCancellationRequested)
        {
            TcpClient tcp;
            try
            {
                tcp = await listener.AcceptTcpClientAsync(ct).ConfigureAwait(false);
                errors = 0;
            }
            catch (Exception e) when (e is OperationCanceledException or ObjectDisposedException or InvalidOperationException)
            {
                return;
            }
            catch (SocketException)
            {
                // Erro repetido no accept não pode virar laço apertado (CPU a 100% no meio do evento).
                try { await Task.Delay(AcceptRetryDelay(++errors), ct).ConfigureAwait(false); }
                catch (OperationCanceledException) { return; }
                continue;
            }
            if (Interlocked.Increment(ref _connections) > MaxConnections)
            {
                Interlocked.Decrement(ref _connections);
                tcp.Dispose();
                continue;
            }
            _ = Task.Run(() => ServeAsync(tcp, ct));
        }
    }

    private async Task ServeAsync(TcpClient tcp, CancellationToken ct)
    {
        try
        {
            tcp.NoDelay = true;
            var stream = tcp.GetStream();
            var ip = (tcp.Client.RemoteEndPoint as IPEndPoint)?.Address ?? IPAddress.None;
            if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();

            // Endereço bloqueado: responde sem ler o pedido nem conferir o código.
            if (_limiter.IsBlocked(ip))
            {
                await RemoteHttp.RespondAndLingerAsync(stream, tcp, 429, "Too Many Requests", ct).ConfigureAwait(false);
                return;
            }

            var head = await RemoteHttp.ReadHeadAsync(stream, ct).ConfigureAwait(false);
            if (head is null) return;
            var (buf, headLength, count) = head.Value;
            if (headLength < 0)
            {
                await RemoteHttp.RespondAndLingerAsync(stream, tcp, 431, "Request Header Fields Too Large", ct).ConfigureAwait(false);
                return;
            }
            var req = HttpRequest.Parse(buf.AsSpan(0, headLength));
            if (req is null)
            {
                await RemoteHttp.WriteAsync(stream, RemoteHttp.Plain(400, "Bad Request"), ct).ConfigureAwait(false);
                return;
            }
            if (req.Method != "GET")
            {
                await RemoteHttp.WriteAsync(stream, RemoteHttp.Plain(404, "Not Found"), ct).ConfigureAwait(false);
                return;
            }

            switch (req.Path)
            {
                case "/":
                    await ServePageAsync(stream, req, ip, ct).ConfigureAwait(false);
                    return;
                case "/ws":
                    await ServeWebSocketAsync(tcp, stream, req, ip, buf.AsMemory(headLength, count - headLength), ct).ConfigureAwait(false);
                    return;
                default:
                    await ServeAssetAsync(stream, req, ct).ConfigureAwait(false);
                    return;
            }
        }
        catch (Exception)
        {
            // Topo da Task da conexão: qualquer falha derruba só esta conexão, nunca o servidor.
        }
        finally
        {
            tcp.Dispose();
            Interlocked.Decrement(ref _connections);
        }
    }

    private bool TokenOk(HttpRequest req, IPAddress ip)
    {
        req.Query.TryGetValue("k", out var k);
        if (RemoteSettings.TokenEquals(k, _token()))
        {
            _limiter.Succeed(ip);
            return true;
        }
        _limiter.Fail(ip);
        return false;
    }

    private async Task ServePageAsync(Stream stream, HttpRequest req, IPAddress ip, CancellationToken ct)
    {
        if (!TokenOk(req, ip))
        {
            await RemoteHttp.WriteAsync(stream, RemoteHttp.Plain(403, "Forbidden"), ct).ConfigureAwait(false);
            return;
        }
        var body = await RemoteHttp.ReadFileAsync(Path.Combine(_webRoot, "remote.html"), ct).ConfigureAwait(false);
        if (body is null)
        {
            await RemoteHttp.WriteAsync(stream, RemoteHttp.Plain(404, "Not Found"), ct).ConfigureAwait(false);
            return;
        }
        // O código vai no endereço: nada de repassá-lo a outro site.
        var page = RemoteHttp.Response(200, "OK", "text/html; charset=utf-8", body, "no-store", "Referrer-Policy: no-referrer\r\n");
        await RemoteHttp.WriteAsync(stream, page, ct).ConfigureAwait(false);
    }

    private async Task ServeAssetAsync(Stream stream, HttpRequest req, CancellationToken ct)
    {
        // Sem código: assets\ é só código estático do build, sem nenhum dado do operador.
        var path = HttpRequest.SafeAssetPath(_webRoot, req.Path);
        var body = path is null ? null : await RemoteHttp.ReadFileAsync(path, ct).ConfigureAwait(false);
        if (body is null)
        {
            await RemoteHttp.WriteAsync(stream, RemoteHttp.Plain(404, "Not Found"), ct).ConfigureAwait(false);
            return;
        }
        await RemoteHttp.WriteAsync(stream, RemoteHttp.Response(200, "OK", RemoteHttp.ContentType(path!), body, "no-cache"), ct).ConfigureAwait(false);
    }

    private async Task ServeWebSocketAsync(TcpClient tcp, Stream stream, HttpRequest req, IPAddress ip, ReadOnlyMemory<byte> extra,
        CancellationToken ct)
    {
        if (!TokenOk(req, ip))
        {
            await RemoteHttp.WriteAsync(stream, RemoteHttp.Plain(403, "Forbidden"), ct).ConfigureAwait(false);
            return;
        }
        if (!RemoteHttp.IsUpgrade(req, out var key))
        {
            await RemoteHttp.WriteAsync(stream, RemoteHttp.Plain(400, "Bad Request"), ct).ConfigureAwait(false);
            return;
        }

        // Só cria a conexão (e o CTS ligado dela) quando há vaga: no 503 não sobra nada para descartar.
        RemoteConnection? conn = null;
        lock (_lock)
        {
            if (_clients.Count < MaxClients)
            {
                conn = new RemoteConnection(tcp, stream, ct);
                _clients.Add(conn);
            }
        }
        if (conn is null)
        {
            await RemoteHttp.WriteAsync(stream, RemoteHttp.Plain(503, "Service Unavailable"), ct).ConfigureAwait(false);
            return;
        }

        try
        {
            // Avisa antes do aceite: quando o celular vê a conexão aberta, a contagem já mudou.
            ClientsChanged?.Invoke();
            await conn.SendAsync(Encoding.ASCII.GetBytes(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
                $"Sec-WebSocket-Accept: {WebSocketFrames.AcceptKey(key)}\r\n\r\n")).ConfigureAwait(false);
            // Aberta e com as boas-vindas na fila no mesmo passo: um Broadcast vem antes (e o Greeting já o
            // inclui) ou depois delas, nunca antes do aceite.
            Task[] greeting;
            lock (_lock)
            {
                conn.Open = true;
                greeting = (Greeting?.Invoke() ?? Array.Empty<string>())
                    .Select(m => conn.SendAsync(WebSocketFrames.EncodeText(m))).ToArray();
            }
            await Task.WhenAll(greeting).ConfigureAwait(false);
            await conn.RunAsync(extra, OnText).ConfigureAwait(false);
        }
        finally
        {
            conn.Close();
            lock (_lock)
            {
                _clients.Remove(conn);
                foreach (var id in _pending.Where(p => p.Value.Conn == conn).Select(p => p.Key).ToList()) _pending.Remove(id);
            }
            ClientsChanged?.Invoke();
        }
    }

    /// <summary>Texto vindo do celular: ping (respondido aqui) ou comando (vai para o sink). O resto é ignorado.</summary>
    private void OnText(RemoteConnection conn, string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(text);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("t", out var t) || t.ValueKind != JsonValueKind.String) return;
            switch (t.GetString())
            {
                case "ping":
                    if (!root.TryGetProperty("c", out var c) || c.ValueKind != JsonValueKind.Number) return;
                    _ = conn.SendAsync(WebSocketFrames.EncodeText($"{{\"t\":\"pong\",\"c\":{c.GetRawText()},\"h\":{NowMs()}}}"));
                    return;
                case "cmd":
                    OnCommand(conn, root);
                    return;
            }
        }
        catch (JsonException)
        {
            // Texto que não é JSON: ignora.
        }
    }

    private void OnCommand(RemoteConnection conn, JsonElement root)
    {
        if (!root.TryGetProperty("cmd", out var cmdValue) || cmdValue.ValueKind != JsonValueKind.String) return;
        if (!root.TryGetProperty("id", out var idValue) || idValue.ValueKind != JsonValueKind.String) return;
        if (!root.TryGetProperty("at", out var atValue) || !atValue.TryGetDouble(out var atDouble)) return;
        var cmd = cmdValue.GetString()!;
        var id = idValue.GetString()!;
        if (cmd.Length == 0 || cmd.Length > MaxIdLength || id.Length == 0 || id.Length > MaxIdLength) return;
        if (atDouble is < 0 or > 1e15) return;

        lock (_lock)
        {
            var now = _clock();
            foreach (var old in _pending.Where(p => now - p.Value.At > PendingTtl).Select(p => p.Key).ToList()) _pending.Remove(old);
            if (_pending.Count >= MaxPending)
                _pending.Remove(_pending.MinBy(p => p.Value.At).Key);
            _pending[id] = (conn, now);
        }
        _sink.Command(cmd, id, (long)atDouble);
    }

    private long NowMs() => (long)(_clock() - DateTime.UnixEpoch).TotalMilliseconds;
}
