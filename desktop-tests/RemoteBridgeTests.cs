using System.Collections.Concurrent;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.WebSockets;
using System.Text.Json;
using GoStage.Desktop.Remote;
using Xunit;

namespace GoStage.Desktop.Tests;

public sealed class RemoteBridgeTests : IDisposable
{
    /// <summary>Página falsa: roda tudo na hora (sem thread de janela) e guarda o que recebeu.</summary>
    private sealed class FakePage : IRemotePage
    {
        public readonly ConcurrentQueue<string> Posts = new();
        public readonly TaskCompletionSource<string> Command = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public void Invoke(Action action) => action();
        public void Post(string json)
        {
            Posts.Enqueue(json);
            if (json.Contains("stagecue:remote:command", StringComparison.Ordinal)) Command.TrySetResult(json);
        }

        public JsonElement LastStatus()
        {
            var last = Posts.Last(p => p.Contains("stagecue:remote:status", StringComparison.Ordinal));
            return JsonDocument.Parse(last).RootElement;
        }
    }

    private static readonly NicInfo Wifi = new("Wi-Fi", "Intel Wi-Fi", NetworkInterfaceType.Wireless80211,
        OperationalStatus.Up, new[] { IPAddress.Parse("192.168.0.10") }, true);

    private readonly string _root = RemoteKit.NewWebRoot();
    private readonly string _settingsPath;
    private readonly FakePage _page = new();
    private readonly RemoteBridge _bridge;
    private readonly List<IDisposable> _disposables = new();

    public RemoteBridgeTests()
    {
        _settingsPath = Path.Combine(_root, "remote.json");
        int first = RemoteKit.FreePort();
        _bridge = new RemoteBridge(_page, _settingsPath, _root, () => RemoteKit.Now, () => new[] { Wifi },
            IPAddress.Loopback, first, first + 10);
    }

    public void Dispose()
    {
        foreach (var d in _disposables) d.Dispose();
        _bridge.Dispose();
        try { Directory.Delete(_root, true); } catch (IOException) { }
    }

    private void FromPage(string json)
    {
        using var doc = JsonDocument.Parse(json);
        _bridge.HandlePageMessage(doc.RootElement.GetProperty("type").GetString()!, doc.RootElement);
    }

    /// <summary>Liga pelo "enable" da página e devolve a porta e o token do link.</summary>
    private (int Port, string Token) Enable()
    {
        _bridge.Open();
        FromPage("{\"type\":\"stagecue:remote:enable\",\"on\":true}");
        var status = _page.LastStatus();
        Assert.True(status.GetProperty("enabled").GetBoolean());
        Assert.Equal(JsonValueKind.Null, status.GetProperty("error").ValueKind);
        int port = status.GetProperty("port").GetInt32();
        var url = status.GetProperty("url").GetString()!;
        Assert.StartsWith($"http://192.168.0.10:{port}/?k=", url);
        Assert.Equal("192.168.0.10", status.GetProperty("addresses")[0].GetString());
        return (port, url[(url.IndexOf("?k=", StringComparison.Ordinal) + 3)..]);
    }

    private async Task<ClientWebSocket> Connect(int port, string token)
    {
        var ws = await RemoteKit.Connect(port, token);
        _disposables.Add(ws);
        return ws;
    }

    private static string Cmd(string id, long at) => $"{{\"t\":\"cmd\",\"cmd\":\"go\",\"id\":\"{id}\",\"at\":{at}}}";

    private const string State = "{\"type\":\"stagecue:remote:state\",\"state\":{\"v\":1,\"ready\":true}}";

    [Fact]
    public void Abrir_Desligado_NaoLigaOServidor()
    {
        _bridge.Open();
        var status = _page.LastStatus();
        Assert.False(status.GetProperty("enabled").GetBoolean());
        Assert.Equal(JsonValueKind.Null, status.GetProperty("url").ValueKind);
        Assert.Equal(0, status.GetProperty("urls").GetArrayLength());
        Assert.Equal(0, status.GetProperty("clients").GetInt32());
    }

    [Fact]
    public async Task Ligar_SalvaToken_ECelularRecebeOEstadoAoConectar()
    {
        var (port, token) = Enable();
        var saved = RemoteSettings.Load(_settingsPath);
        Assert.True(saved.Enabled);
        Assert.Equal(token, saved.Token);

        FromPage(State);
        var ws = await Connect(port, token);
        Assert.Equal("{\"t\":\"page\",\"ok\":true}", await RemoteKit.Receive(ws));
        Assert.Equal("{\"t\":\"state\",\"s\":{\"v\":1,\"ready\":true}}", await RemoteKit.Receive(ws));
        Assert.True(RemoteSettings.Load(_settingsPath).EverConnected);
        Assert.Equal(1, _page.LastStatus().GetProperty("clients").GetInt32());
    }

    [Fact]
    public async Task ComandoAtrasado_Late_SemPostParaAPagina()
    {
        var (port, token) = Enable();
        FromPage(State);
        var ws = await Connect(port, token);
        await RemoteKit.Receive(ws);
        await RemoteKit.Receive(ws);

        await RemoteKit.Send(ws, Cmd("a1", RemoteKit.NowMs - 2500));
        Assert.Equal("{\"t\":\"ack\",\"id\":\"a1\",\"result\":\"late\"}", await RemoteKit.Receive(ws));
        Assert.DoesNotContain(_page.Posts, p => p.Contains("stagecue:remote:command", StringComparison.Ordinal));
    }

    [Fact]
    public async Task PaginaNaoPronta_Unavailable()
    {
        var (port, token) = Enable();
        var ws = await Connect(port, token);
        Assert.Equal("{\"t\":\"page\",\"ok\":false}", await RemoteKit.Receive(ws));

        await RemoteKit.Send(ws, Cmd("a1", RemoteKit.NowMs));
        Assert.Equal("{\"t\":\"ack\",\"id\":\"a1\",\"result\":\"unavailable\"}", await RemoteKit.Receive(ws));
        Assert.DoesNotContain(_page.Posts, p => p.Contains("stagecue:remote:command", StringComparison.Ordinal));
    }

    [Fact]
    public async Task PaginaRecarregando_AvisaOsCelulares_EVoltaNoProximoEstado()
    {
        var (port, token) = Enable();
        FromPage(State);
        var ws = await Connect(port, token);
        await RemoteKit.Receive(ws);
        await RemoteKit.Receive(ws);

        _bridge.PageReloading();
        Assert.Equal("{\"t\":\"page\",\"ok\":false}", await RemoteKit.Receive(ws));
        await RemoteKit.Send(ws, Cmd("a1", RemoteKit.NowMs));
        Assert.Equal("{\"t\":\"ack\",\"id\":\"a1\",\"result\":\"unavailable\"}", await RemoteKit.Receive(ws));

        // Batimento da página velha, ainda viva até descarregar: não pode marcar a página como pronta.
        FromPage(State);
        await RemoteKit.Send(ws, Cmd("a2", RemoteKit.NowMs));
        Assert.Equal("{\"t\":\"ack\",\"id\":\"a2\",\"result\":\"unavailable\"}", await RemoteKit.Receive(ws));
        Assert.DoesNotContain(_page.Posts, p => p.Contains("stagecue:remote:command", StringComparison.Ordinal));

        // A página nova se apresenta (hello, respondido com status) e manda o estado: pronta de novo.
        int statuses = _page.Posts.Count(p => p.Contains("stagecue:remote:status", StringComparison.Ordinal));
        FromPage("{\"type\":\"stagecue:remote:hello\"}");
        Assert.Equal(statuses + 1, _page.Posts.Count(p => p.Contains("stagecue:remote:status", StringComparison.Ordinal)));
        FromPage(State);
        Assert.Equal("{\"t\":\"page\",\"ok\":true}", await RemoteKit.Receive(ws));
        Assert.Equal("{\"t\":\"state\",\"s\":{\"v\":1,\"ready\":true}}", await RemoteKit.Receive(ws));
    }

    [Fact]
    public async Task AckDaPagina_ChegaSoAoCelularQueMandou()
    {
        var (port, token) = Enable();
        FromPage(State);
        var a = await Connect(port, token);
        var b = await Connect(port, token);
        foreach (var ws in new[] { a, b })
        {
            await RemoteKit.Receive(ws);
            await RemoteKit.Receive(ws);
        }

        await RemoteKit.Send(a, Cmd("a1", RemoteKit.NowMs));
        var posted = JsonDocument.Parse(await RemoteKit.Within(_page.Command.Task)).RootElement;
        Assert.Equal("go", posted.GetProperty("cmd").GetString());
        Assert.Equal("a1", posted.GetProperty("id").GetString());

        FromPage("{\"type\":\"stagecue:remote:ack\",\"id\":\"a1\",\"result\":\"ok\"}");
        Assert.Equal("{\"t\":\"ack\",\"id\":\"a1\",\"result\":\"ok\"}", await RemoteKit.Receive(a));
        // O próximo do B é o estado seguinte, não o ack do A.
        FromPage(State);
        Assert.Equal("{\"t\":\"state\",\"s\":{\"v\":1,\"ready\":true}}", await RemoteKit.Receive(b));
    }

    [Fact]
    public async Task TrocarCodigo_DerrubaOsCelulares_ESalvaOutroToken()
    {
        var (port, token) = Enable();
        var ws = await Connect(port, token);
        await RemoteKit.Receive(ws);

        FromPage("{\"type\":\"stagecue:remote:rotate\"}");
        Assert.Equal("<close>", await RemoteKit.Receive(ws));
        var saved = RemoteSettings.Load(_settingsPath);
        Assert.NotEqual(token, saved.Token);
        Assert.EndsWith("?k=" + saved.Token, _page.LastStatus().GetProperty("url").GetString());
        Assert.Equal(403, (await RemoteKit.Get(port, "/?k=" + token)).Code);
    }

    [Fact]
    public async Task Desligar_ParaOServidor_ESalva()
    {
        var (port, _) = Enable();
        FromPage("{\"type\":\"stagecue:remote:enable\",\"on\":false}");
        var status = _page.LastStatus();
        Assert.False(status.GetProperty("enabled").GetBoolean());
        Assert.Equal(JsonValueKind.Null, status.GetProperty("port").ValueKind);
        Assert.False(RemoteSettings.Load(_settingsPath).Enabled);
        await Assert.ThrowsAnyAsync<Exception>(() => RemoteKit.Get(port, "/assets/a.js"));
    }

    [Fact]
    public void AbrirComEnabledSalvo_IniciaOServidor()
    {
        new RemoteSettings { Enabled = true, Token = "abc" }.Save(_settingsPath);
        int first = RemoteKit.FreePort();
        using var bridge = new RemoteBridge(_page, _settingsPath, _root, () => RemoteKit.Now, () => new[] { Wifi },
            IPAddress.Loopback, first, first + 10);
        bridge.Open();
        var status = _page.LastStatus();
        Assert.True(status.GetProperty("enabled").GetBoolean());
        Assert.EndsWith("/?k=abc", status.GetProperty("url").GetString());
    }

    [Fact]
    public void AbrirComEnabledSemToken_GeraESalvaOToken()
    {
        new RemoteSettings { Enabled = true, Token = "" }.Save(_settingsPath);
        int first = RemoteKit.FreePort();
        using var bridge = new RemoteBridge(_page, _settingsPath, _root, () => RemoteKit.Now, () => new[] { Wifi },
            IPAddress.Loopback, first, first + 10);
        bridge.Open();
        var url = _page.LastStatus().GetProperty("url").GetString()!;
        var token = url[(url.IndexOf("?k=", StringComparison.Ordinal) + 3)..];
        Assert.Equal(22, token.Length);
        Assert.Equal(token, RemoteSettings.Load(_settingsPath).Token);
    }

    [Fact]
    public void Status_TrazOLinkCompletoDeCadaEndereco()
    {
        var two = new NicInfo("Ethernet", "Realtek", NetworkInterfaceType.Ethernet, OperationalStatus.Up,
            new[] { IPAddress.Parse("192.168.0.10"), IPAddress.Parse("10.0.0.5") }, true);
        new RemoteSettings { Enabled = true, Token = "abc" }.Save(_settingsPath);
        int first = RemoteKit.FreePort();
        using var bridge = new RemoteBridge(_page, _settingsPath, _root, () => RemoteKit.Now, () => new[] { two },
            IPAddress.Loopback, first, first + 10);
        bridge.Open();
        var status = _page.LastStatus();
        int port = status.GetProperty("port").GetInt32();
        var urls = status.GetProperty("urls").EnumerateArray().Select(u => u.GetString()).ToArray();
        Assert.Equal(new[] { $"http://192.168.0.10:{port}/?k=abc", $"http://10.0.0.5:{port}/?k=abc" }, urls);
        Assert.Equal(urls[0], status.GetProperty("url").GetString());
    }

    [Fact]
    public async Task DesligarELigar_VoltaNaMesmaPorta_ESalvaAPorta()
    {
        var (port, token) = Enable();
        Assert.Equal(port, RemoteSettings.Load(_settingsPath).Port);
        Assert.Equal(200, (await RemoteKit.Get(port, "/?k=" + token)).Code);
        for (int i = 0; i < 2; i++)
        {
            FromPage("{\"type\":\"stagecue:remote:enable\",\"on\":false}");
            FromPage("{\"type\":\"stagecue:remote:enable\",\"on\":true}");
            Assert.Equal(port, _page.LastStatus().GetProperty("port").GetInt32());
        }
    }

    [Fact]
    public void Reabrir_UsaAPortaSalva()
    {
        int first = RemoteKit.FreePort();
        new RemoteSettings { Enabled = true, Token = "abc", Port = first + 3 }.Save(_settingsPath);
        using var bridge = new RemoteBridge(_page, _settingsPath, _root, () => RemoteKit.Now, () => new[] { Wifi },
            IPAddress.Loopback, first, first + 10);
        bridge.Open();
        Assert.Equal(first + 3, _page.LastStatus().GetProperty("port").GetInt32());
    }
}
