using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using GoStage.Desktop.Remote;
using Xunit;

namespace GoStage.Desktop.Tests;

/// <summary>Ajudas comuns dos testes do servidor e da ponte: tudo em 127.0.0.1, com prazos curtos.</summary>
internal static class RemoteKit
{
    public static readonly DateTime Now = new(2026, 12, 8, 12, 0, 0, DateTimeKind.Utc);
    public static long NowMs => (long)(Now - DateTime.UnixEpoch).TotalMilliseconds;
    public static readonly TimeSpan Wait = TimeSpan.FromSeconds(5);

    /// <summary>Pasta web\ temporária com remote.html e assets\a.js.</summary>
    public static string NewWebRoot(bool withHtml = true)
    {
        var root = Path.Combine(Path.GetTempPath(), "gostage-remote-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(Path.Combine(root, "assets"));
        if (withHtml) File.WriteAllText(Path.Combine(root, "remote.html"), "<!doctype html><p>controle</p>");
        File.WriteAllText(Path.Combine(root, "assets", "a.js"), "console.log(1)");
        return root;
    }

    public static int FreePort()
    {
        var l = new TcpListener(IPAddress.Loopback, 0);
        l.Start();
        int port = ((IPEndPoint)l.LocalEndpoint).Port;
        l.Stop();
        return port;
    }

    /// <summary>Pedido HTTP cru; devolve o código e o corpo (o servidor fecha a conexão no fim).</summary>
    public static async Task<(int Code, string Body)> Get(int port, string target, string extraHeaders = "")
    {
        using var tcp = new TcpClient();
        await tcp.ConnectAsync(IPAddress.Loopback, port);
        var s = tcp.GetStream();
        await s.WriteAsync(Encoding.ASCII.GetBytes($"GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n{extraHeaders}\r\n"));
        using var ms = new MemoryStream();
        using var cts = new CancellationTokenSource(Wait);
        await s.CopyToAsync(ms, cts.Token);
        var text = Encoding.UTF8.GetString(ms.ToArray());
        int code = int.Parse(text.Split(' ')[1]);
        int body = text.IndexOf("\r\n\r\n", StringComparison.Ordinal) + 4;
        return (code, text[body..]);
    }

    public static async Task<ClientWebSocket> Connect(int port, string token)
    {
        var ws = new ClientWebSocket();
        using var cts = new CancellationTokenSource(Wait);
        await ws.ConnectAsync(new Uri($"ws://127.0.0.1:{port}/ws?k={token}"), cts.Token);
        return ws;
    }

    public static async Task Send(ClientWebSocket ws, string text)
    {
        using var cts = new CancellationTokenSource(Wait);
        await ws.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, cts.Token);
    }

    /// <summary>Próxima mensagem de texto; "&lt;close&gt;" se o servidor fechou.</summary>
    public static async Task<string> Receive(ClientWebSocket ws)
    {
        var buf = new byte[8192];
        using var ms = new MemoryStream();
        using var cts = new CancellationTokenSource(Wait);
        while (true)
        {
            var r = await ws.ReceiveAsync(buf, cts.Token);
            if (r.MessageType == WebSocketMessageType.Close) return "<close>";
            ms.Write(buf, 0, r.Count);
            if (r.EndOfMessage) return Encoding.UTF8.GetString(ms.ToArray());
        }
    }

    public static Task Within(Task t) => t.WaitAsync(Wait);
    public static Task<T> Within<T>(Task<T> t) => t.WaitAsync(Wait);
}

public sealed class RemoteServerTests : IDisposable
{
    private const string Token = "certo";

    private sealed class FakeSink : IRemoteSink
    {
        public readonly TaskCompletionSource<(string Cmd, string Id, long At)> Got = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void Command(string cmd, string id, long at) => Got.TrySetResult((cmd, id, at));
    }

    private readonly string _root = RemoteKit.NewWebRoot();
    private readonly List<RemoteServer> _servers = new();
    private readonly List<IDisposable> _disposables = new();

    public void Dispose()
    {
        foreach (var d in _disposables) d.Dispose();
        foreach (var s in _servers) s.Stop();
        try { Directory.Delete(_root, true); } catch (IOException) { }
    }

    private RemoteServer NewServer(out int port, FakeSink? sink = null, string? root = null)
    {
        var server = new RemoteServer(root ?? _root, () => Token, new AttemptLimiter(() => RemoteKit.Now),
            sink ?? new FakeSink(), () => RemoteKit.Now, IPAddress.Loopback);
        _servers.Add(server);
        int first = RemoteKit.FreePort();
        port = server.Start(first, first + 10);
        return server;
    }

    private async Task<ClientWebSocket> Connect(int port)
    {
        var ws = await RemoteKit.Connect(port, Token);
        _disposables.Add(ws);
        return ws;
    }

    // ---------- HTTP ----------

    [Fact]
    public async Task Pagina_TokenCerto_200ComOHtml()
    {
        NewServer(out int port);
        var (code, body) = await RemoteKit.Get(port, "/?k=certo");
        Assert.Equal(200, code);
        Assert.Equal("<!doctype html><p>controle</p>", body);
    }

    [Fact]
    public async Task Pagina_TokenErrado_403()
    {
        NewServer(out int port);
        Assert.Equal(403, (await RemoteKit.Get(port, "/?k=errado")).Code);
        Assert.Equal(403, (await RemoteKit.Get(port, "/")).Code);
    }

    [Fact]
    public async Task CincoErros_DepoisOCerto_429()
    {
        NewServer(out int port);
        for (int i = 0; i < 5; i++) Assert.Equal(403, (await RemoteKit.Get(port, "/?k=errado")).Code);
        Assert.Equal(429, (await RemoteKit.Get(port, "/?k=certo")).Code);
    }

    [Fact]
    public async Task Pagina_SemRemoteHtml_404()
    {
        var empty = RemoteKit.NewWebRoot(withHtml: false);
        try
        {
            NewServer(out int port, root: empty);
            Assert.Equal(404, (await RemoteKit.Get(port, "/?k=certo")).Code);
        }
        finally { Directory.Delete(empty, true); }
    }

    [Fact]
    public async Task Assets_SemToken_200_ETravessia_404()
    {
        NewServer(out int port);
        var (code, body) = await RemoteKit.Get(port, "/assets/a.js");
        Assert.Equal(200, code);
        Assert.Equal("console.log(1)", body);
        Assert.Equal(404, (await RemoteKit.Get(port, "/assets/..%2fremote.html")).Code);
        Assert.Equal(404, (await RemoteKit.Get(port, "/assets/nao-existe.js")).Code);
    }

    [Fact]
    public async Task OutraRota_404()
    {
        NewServer(out int port);
        Assert.Equal(404, (await RemoteKit.Get(port, "/outra?k=certo")).Code);
    }

    [Fact]
    public async Task WebSocket_TokenErrado_403()
    {
        NewServer(out int port);
        var (code, _) = await RemoteKit.Get(port, "/ws?k=errado",
            "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n");
        Assert.Equal(403, code);
    }

    // ---------- WebSocket ----------

    [Fact]
    public async Task WebSocket_Conecta_ComandoChegaAoSink()
    {
        var sink = new FakeSink();
        var server = NewServer(out int port, sink);
        var ws = await Connect(port);
        Assert.Equal(1, server.Clients);

        await RemoteKit.Send(ws, $"{{\"t\":\"cmd\",\"cmd\":\"go\",\"id\":\"x\",\"at\":{RemoteKit.NowMs}}}");
        var got = await RemoteKit.Within(sink.Got.Task);
        Assert.Equal(("go", "x", RemoteKit.NowMs), got);
    }

    [Fact]
    public async Task Ping_RecebePongComHoraDoHost()
    {
        NewServer(out int port);
        var ws = await Connect(port);
        await RemoteKit.Send(ws, "{\"t\":\"ping\",\"c\":5}");
        Assert.Equal($"{{\"t\":\"pong\",\"c\":5,\"h\":{RemoteKit.NowMs}}}", await RemoteKit.Receive(ws));
    }

    [Fact]
    public async Task QuadroGrande_FechaSoAqueleCliente()
    {
        var server = NewServer(out int port);
        var bad = await Connect(port);
        var good = await Connect(port);
        Assert.Equal(2, server.Clients);

        var oneLeft = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        server.ClientsChanged += () => { if (server.Clients == 1) oneLeft.TrySetResult(); };
        try
        {
            await RemoteKit.Send(bad, new string('a', 5000));
            Assert.Equal("<close>", await RemoteKit.Receive(bad));
        }
        catch (Exception e) when (e is WebSocketException or IOException)
        {
            // Fechado sem o quadro de fechamento: também vale.
        }
        await RemoteKit.Within(oneLeft.Task);

        server.Broadcast("{\"t\":\"teste\"}");
        Assert.Equal("{\"t\":\"teste\"}", await RemoteKit.Receive(good));
    }

    [Fact]
    public async Task ClienteCaiNoMeioDoQuadro_ClientsVoltaAZero()
    {
        var server = NewServer(out int port);
        using var tcp = new TcpClient();
        await tcp.ConnectAsync(IPAddress.Loopback, port);
        var s = tcp.GetStream();
        await s.WriteAsync(Encoding.ASCII.GetBytes(
            "GET /ws?k=certo HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"));
        var head = new List<byte>();
        var one = new byte[1];
        using (var cts = new CancellationTokenSource(RemoteKit.Wait))
        {
            while (!Encoding.ASCII.GetString(head.ToArray()).EndsWith("\r\n\r\n", StringComparison.Ordinal))
            {
                Assert.Equal(1, await s.ReadAsync(one, cts.Token));
                head.Add(one[0]);
            }
        }
        Assert.StartsWith("HTTP/1.1 101", Encoding.ASCII.GetString(head.ToArray()));
        Assert.Contains("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", Encoding.ASCII.GetString(head.ToArray()));
        Assert.Equal(1, server.Clients);

        var zero = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        server.ClientsChanged += () => { if (server.Clients == 0) zero.TrySetResult(); };
        await s.WriteAsync(new byte[] { 0x81, 0x85, 1, 2, 3, 4, 0x41 }); // quadro de 5 bytes, só 1 enviado
        tcp.Close();
        await RemoteKit.Within(zero.Task);
        Assert.Equal(0, server.Clients);
    }

    [Fact]
    public async Task NonoCliente_503()
    {
        var server = NewServer(out int port);
        for (int i = 0; i < RemoteServer.MaxClients; i++) await Connect(port);
        Assert.Equal(8, server.Clients);
        var (code, _) = await RemoteKit.Get(port, "/ws?k=certo",
            "Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n");
        Assert.Equal(503, code);
    }

    [Fact]
    public async Task DropAll_DerrubaTodos()
    {
        var server = NewServer(out int port);
        await Connect(port);
        await Connect(port);
        var zero = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        server.ClientsChanged += () => { if (server.Clients == 0) zero.TrySetResult(); };
        server.DropAll();
        await RemoteKit.Within(zero.Task);
    }

    // ---------- Porta ----------

    [Fact]
    public void PortaOcupada_UsaAProxima()
    {
        int busy = RemoteKit.FreePort();
        var blocker = new TcpListener(IPAddress.Loopback, busy);
        blocker.Start();
        try
        {
            var server = new RemoteServer(_root, () => Token, new AttemptLimiter(() => RemoteKit.Now),
                new FakeSink(), () => RemoteKit.Now, IPAddress.Loopback);
            _servers.Add(server);
            Assert.Equal(busy + 1, server.Start(busy, busy + 10));
        }
        finally { blocker.Stop(); }
    }

    [Fact]
    public async Task PararELigar_DepoisDeAtenderPedidos_VoltaNaMesmaPorta()
    {
        var server = NewServer(out int port);
        // O servidor fecha primeiro (Connection: close): a porta fica com conexões em TIME_WAIT.
        for (int i = 0; i < 3; i++) Assert.Equal(200, (await RemoteKit.Get(port, "/?k=certo")).Code);
        server.Stop();
        Assert.Equal(port, server.Start(port, port + 10));
        Assert.Equal(200, (await RemoteKit.Get(port, "/?k=certo")).Code);
        server.Stop();
        Assert.Equal(port, server.Start(port, port + 10));
    }

    [Fact]
    public void DoisServidores_NaoDividemAPorta()
    {
        NewServer(out int port);
        var other = new RemoteServer(_root, () => Token, new AttemptLimiter(() => RemoteKit.Now),
            new FakeSink(), () => RemoteKit.Now, IPAddress.Loopback);
        _servers.Add(other);
        Assert.Equal(port + 1, other.Start(port, port + 10));
    }

    [Fact]
    public void PortaPreferida_TentaPrimeiro_EForaDoIntervaloEIgnorada()
    {
        int first = RemoteKit.FreePort();
        var server = new RemoteServer(_root, () => Token, new AttemptLimiter(() => RemoteKit.Now),
            new FakeSink(), () => RemoteKit.Now, IPAddress.Loopback);
        _servers.Add(server);
        Assert.Equal(first + 3, server.Start(first, first + 10, preferred: first + 3));
        server.Stop();
        Assert.Equal(first, server.Start(first, first + 10, preferred: 99999));
    }

    [Fact]
    public void FalhaAoCriarOSocket_ViraRemoteStartException()
    {
        var server = new RemoteServer(_root, () => Token, new AttemptLimiter(() => RemoteKit.Now),
            new FakeSink(), () => RemoteKit.Now, IPAddress.Loopback);
        // Porta inválida: o próprio TcpListener recusa antes de abrir o socket.
        var e = Assert.Throws<RemoteStartException>(() => server.Start(70000, 70000));
        Assert.Contains("porta", e.Message);
    }

    [Fact]
    public void ErroNoAccept_EsperaCrescenteAteUmSegundo()
    {
        Assert.Equal(TimeSpan.FromMilliseconds(100), RemoteServer.AcceptRetryDelay(1));
        Assert.Equal(TimeSpan.FromMilliseconds(200), RemoteServer.AcceptRetryDelay(2));
        Assert.Equal(TimeSpan.FromMilliseconds(800), RemoteServer.AcceptRetryDelay(4));
        Assert.Equal(TimeSpan.FromSeconds(1), RemoteServer.AcceptRetryDelay(5));
        Assert.Equal(TimeSpan.FromSeconds(1), RemoteServer.AcceptRetryDelay(1000));
    }

    [Fact]
    public void TodasAsPortasOcupadas_RemoteStartException()
    {
        int busy = RemoteKit.FreePort();
        var blocker = new TcpListener(IPAddress.Loopback, busy);
        blocker.Start();
        try
        {
            var server = new RemoteServer(_root, () => Token, new AttemptLimiter(() => RemoteKit.Now),
                new FakeSink(), () => RemoteKit.Now, IPAddress.Loopback);
            var e = Assert.Throws<RemoteStartException>(() => server.Start(busy, busy));
            Assert.Contains("porta", e.Message);
        }
        finally { blocker.Stop(); }
    }
}
