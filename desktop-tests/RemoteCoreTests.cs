using System.Net;
using System.Net.NetworkInformation;
using System.Text.RegularExpressions;
using GoStage.Desktop.Remote;
using Xunit;

namespace GoStage.Desktop.Tests;

public class RemoteCoreTests
{
    // ---------- WebSocketFrames ----------

    [Fact]
    public void AcceptKey_ExemploDaRfc()
    {
        Assert.Equal("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", WebSocketFrames.AcceptKey("dGhlIHNhbXBsZSBub25jZQ=="));
    }

    [Fact]
    public void Decode_TextoMascaradoDaRfc()
    {
        byte[] f = { 0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58 };
        var r = WebSocketFrames.TryDecode(f, out int consumed);
        Assert.Equal(FrameKind.Text, r.Kind);
        Assert.Equal("Hello", r.Text);
        Assert.Equal(11, consumed);
    }

    [Fact]
    public void Decode_SemMascara_Invalido()
    {
        byte[] f = { 0x81, 0x05, (byte)'H', (byte)'e', (byte)'l', (byte)'l', (byte)'o' };
        Assert.Equal(FrameKind.Invalid, WebSocketFrames.TryDecode(f, out _).Kind);
    }

    [Fact]
    public void Decode_Payload5000_Invalido()
    {
        var f = new byte[2 + 2 + 4 + 5000];
        f[0] = 0x81; f[1] = 0x80 | 126; f[2] = 5000 >> 8; f[3] = 5000 & 0xff;
        Assert.Equal(FrameKind.Invalid, WebSocketFrames.TryDecode(f, out _).Kind);
    }

    [Fact]
    public void Decode_MetadeDoQuadro_Incompleto()
    {
        byte[] f = { 0x81, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f };
        Assert.Equal(FrameKind.Incomplete, WebSocketFrames.TryDecode(f, out int consumed).Kind);
        Assert.Equal(0, consumed);
    }

    [Fact]
    public void Decode_Fragmentado_Invalido()
    {
        byte[] f = { 0x01, 0x85, 0x37, 0xfa, 0x21, 0x3d, 0x7f, 0x9f, 0x4d, 0x51, 0x58 };
        Assert.Equal(FrameKind.Invalid, WebSocketFrames.TryDecode(f, out _).Kind);
    }

    [Fact]
    public void Decode_PingECloseMascarados()
    {
        byte[] ping = { 0x89, 0x80, 1, 2, 3, 4 };
        Assert.Equal(FrameKind.Ping, WebSocketFrames.TryDecode(ping, out int c1).Kind);
        Assert.Equal(6, c1);
        byte[] close = { 0x88, 0x80, 1, 2, 3, 4 };
        Assert.Equal(FrameKind.Close, WebSocketFrames.TryDecode(close, out _).Kind);
    }

    [Fact]
    public void Encode_TextoSemMascara()
    {
        var b = WebSocketFrames.EncodeText("Hi");
        Assert.Equal(new byte[] { 0x81, 0x02, (byte)'H', (byte)'i' }, b);
        Assert.Equal(new byte[] { 0x88, 0x00 }, WebSocketFrames.EncodeClose());
        Assert.Equal(new byte[] { 0x8A, 0x01, 0x07 }, WebSocketFrames.EncodePong(new byte[] { 7 }));
    }

    [Fact]
    public void Encode_TextoLongoUsaComprimentoEstendido()
    {
        var b = WebSocketFrames.EncodeText(new string('a', 300));
        Assert.Equal(0x81, b[0]);
        Assert.Equal(126, b[1]);
        Assert.Equal(300, (b[2] << 8) | b[3]);
        Assert.Equal(4 + 300, b.Length);
    }

    // ---------- HttpRequest ----------

    [Fact]
    public void SafeAssetPath_RecusaPerigosos()
    {
        var root = Path.Combine(Path.GetTempPath(), "web");
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/../remote.json"));
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/%2e%2e/x.js"));
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/a\\b.js"));
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/x.exe"));
        Assert.Null(HttpRequest.SafeAssetPath(root, "/outro/x.js"));
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/a/b.js"));
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/c:x.js"));
    }

    [Fact]
    public void SafeAssetPath_AceitaAsset()
    {
        var root = Path.Combine(Path.GetTempPath(), "web");
        var p = HttpRequest.SafeAssetPath(root, "/assets/remote-AB12.js");
        Assert.Equal(Path.Combine(root, "assets", "remote-AB12.js"), p);
    }

    [Fact]
    public void Parse_RequisicaoComQueryECabecalhos()
    {
        var raw = System.Text.Encoding.ASCII.GetBytes("GET /ws?t=abc%20d&x=1 HTTP/1.1\r\nHost: a\r\nUpgrade: websocket\r\n\r\n");
        var r = HttpRequest.Parse(raw);
        Assert.NotNull(r);
        Assert.Equal("GET", r!.Method);
        Assert.Equal("/ws", r.Path);
        Assert.Equal("abc d", r.Query["t"]);
        Assert.Equal("1", r.Query["x"]);
        Assert.Equal("websocket", r.Headers["upgrade"]);
    }

    private static byte[] RequestWithSize(int total)
    {
        const string head = "GET / HTTP/1.1\r\nX: ";
        const string tail = "\r\n\r\n";
        return System.Text.Encoding.ASCII.GetBytes(head + new string('a', total - head.Length - tail.Length) + tail);
    }

    [Fact]
    public void Parse_Cabecalho8KiB_AceitoEMaiorRecusado()
    {
        Assert.Equal(8192, RequestWithSize(8192).Length);
        Assert.NotNull(HttpRequest.Parse(RequestWithSize(8192)));
        Assert.Null(HttpRequest.Parse(RequestWithSize(8193)));
    }

    [Fact]
    public void Parse_LinhaInicialInvalida_Nulo()
    {
        Assert.Null(HttpRequest.Parse(System.Text.Encoding.ASCII.GetBytes("lixo\r\n\r\n")));
    }

    [Fact]
    public void SafeAssetPath_RecusaEscapesEPontoFinal()
    {
        var root = Path.Combine(Path.GetTempPath(), "web");
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/a%2fb.js"));
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/%252e%252e/x.js"));
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/x.js."));
        Assert.Null(HttpRequest.SafeAssetPath(root, "/assets/x.js "));
    }

    [Fact]
    public void Decode_Payload4096Aceito_OutrosCasosInvalidos()
    {
        var ok = new byte[2 + 2 + 4 + 4096];
        ok[0] = 0x81; ok[1] = 0x80 | 126; ok[2] = 4096 >> 8; ok[3] = 4096 & 0xff;
        Array.Fill(ok, (byte)'a', 8, 4096);
        Assert.Equal(FrameKind.Text, WebSocketFrames.TryDecode(ok, out int c).Kind);
        Assert.Equal(ok.Length, c);

        // 5000 bytes com só o cabeçalho: recusado sem esperar o corpo.
        byte[] head = { 0x81, 0x80 | 126, 5000 >> 8, 5000 & 0xff };
        Assert.Equal(FrameKind.Invalid, WebSocketFrames.TryDecode(head, out _).Kind);

        Assert.Equal(FrameKind.Invalid, WebSocketFrames.TryDecode(new byte[] { 0x82, 0x80, 1, 2, 3, 4 }, out _).Kind);
        Assert.Equal(FrameKind.Invalid, WebSocketFrames.TryDecode(new byte[] { 0xC1, 0x80, 1, 2, 3, 4 }, out _).Kind);
        Assert.Equal(FrameKind.Invalid, WebSocketFrames.TryDecode(new byte[] { 0x81, 0x80 | 127, 0, 0, 0, 0, 0, 0, 0, 1 }, out _).Kind);
        Assert.Equal(FrameKind.Invalid, WebSocketFrames.TryDecode(new byte[] { 0x81, 0x81, 0, 0, 0, 0, 0xFF }, out _).Kind);
    }

    [Fact]
    public void Limiter_IpsIndependentes()
    {
        var now = DateTime.UtcNow;
        var lim = new AttemptLimiter(() => now);
        var a = IPAddress.Parse("10.0.0.1");
        var b = IPAddress.Parse("10.0.0.2");
        for (int i = 0; i < 5; i++) lim.Fail(a);
        Assert.True(lim.IsBlocked(a));
        Assert.False(lim.IsBlocked(b));
    }

    // ---------- AttemptLimiter ----------

    [Fact]
    public void Limiter_CincoFalhasBloqueiamPor30s()
    {
        var now = new DateTime(2026, 1, 1, 12, 0, 0, DateTimeKind.Utc);
        var lim = new AttemptLimiter(() => now);
        var ip = IPAddress.Parse("192.168.0.9");
        for (int i = 0; i < 4; i++) lim.Fail(ip);
        Assert.False(lim.IsBlocked(ip));
        lim.Fail(ip);
        Assert.True(lim.IsBlocked(ip));
        now = now.AddSeconds(29);
        Assert.True(lim.IsBlocked(ip));
        now = now.AddSeconds(2);
        Assert.False(lim.IsBlocked(ip));
    }

    [Fact]
    public void Limiter_SucceedZera()
    {
        var now = DateTime.UtcNow;
        var lim = new AttemptLimiter(() => now);
        var ip = IPAddress.Parse("10.0.0.2");
        for (int i = 0; i < 4; i++) lim.Fail(ip);
        lim.Succeed(ip);
        lim.Fail(ip);
        Assert.False(lim.IsBlocked(ip));
    }

    // ---------- RemoteSettings ----------

    [Fact]
    public void TokenEquals_VazioNuncaConfere()
    {
        Assert.False(RemoteSettings.TokenEquals("", ""));
        Assert.False(RemoteSettings.TokenEquals(null, "abc"));
        Assert.False(RemoteSettings.TokenEquals("abc", "abd"));
        Assert.True(RemoteSettings.TokenEquals("abc", "abc"));
    }

    [Fact]
    public void NewToken_22CharsBase64Url()
    {
        var a = RemoteSettings.NewToken();
        var b = RemoteSettings.NewToken();
        Assert.Equal(22, a.Length);
        Assert.Matches(new Regex("^[A-Za-z0-9_-]{22}$"), a);
        Assert.NotEqual(a, b);
    }

    [Fact]
    public void Settings_ArquivoCorrompidoDaPadrao()
    {
        var dir = Directory.CreateTempSubdirectory().FullName;
        try
        {
            var p = Path.Combine(dir, "remote.json");
            File.WriteAllText(p, "{nao é json");
            var s = RemoteSettings.Load(p);
            Assert.False(s.Enabled);
            Assert.Equal("", s.Token);
            Assert.False(s.EverConnected);
            var s2 = RemoteSettings.Load(Path.Combine(dir, "nao-existe.json"));
            Assert.False(s2.Enabled);
        }
        finally { Directory.Delete(dir, true); }
    }

    [Fact]
    public void Settings_RoundtripConservaValores()
    {
        var dir = Directory.CreateTempSubdirectory().FullName;
        try
        {
            var p = Path.Combine(dir, "remote.json");
            new RemoteSettings { Enabled = true, Token = "tok123", EverConnected = true }.Save(p);
            var s = RemoteSettings.Load(p);
            Assert.True(s.Enabled);
            Assert.Equal("tok123", s.Token);
            Assert.True(s.EverConnected);
            Assert.Empty(Directory.GetFiles(dir, "*.tmp"));
        }
        finally { Directory.Delete(dir, true); }
    }

    // ---------- NetworkAddresses ----------

    private static NicInfo Nic(string name, string desc, string ip, bool gw = true,
        OperationalStatus st = OperationalStatus.Up, NetworkInterfaceType t = NetworkInterfaceType.Ethernet)
        => new(name, desc, t, st, new[] { IPAddress.Parse(ip) }, gw);

    [Fact]
    public void Choose_WifiComGatewayEVirtual_SoWifi()
    {
        var r = NetworkAddresses.Choose(new[]
        {
            Nic("vEthernet (Default Switch)", "Hyper-V Virtual Ethernet Adapter", "172.20.0.1", gw: false),
            Nic("Wi-Fi", "Intel Wi-Fi 6", "192.168.0.10", t: NetworkInterfaceType.Wireless80211),
        });
        Assert.Equal(new[] { IPAddress.Parse("192.168.0.10") }, r);
    }

    [Fact]
    public void Choose_SoVirtual_UsaVirtual()
    {
        var r = NetworkAddresses.Choose(new[] { Nic("vEthernet (WSL)", "Hyper-V Virtual Ethernet Adapter", "172.30.0.1") });
        Assert.Equal(new[] { IPAddress.Parse("172.30.0.1") }, r);
    }

    [Fact]
    public void Choose_ApipaEDownFicamDeFora()
    {
        var r = NetworkAddresses.Choose(new[]
        {
            Nic("Ethernet", "Realtek", "169.254.3.4"),
            Nic("Wi-Fi", "Intel", "192.168.0.10", st: OperationalStatus.Down),
            Nic("Loop", "Loopback", "127.0.0.1", t: NetworkInterfaceType.Loopback),
        });
        Assert.Empty(r);
    }

    [Fact]
    public void Choose_DuasReaisComGateway_NaOrdemDeEntrada()
    {
        var r = NetworkAddresses.Choose(new[]
        {
            Nic("Ethernet", "Realtek", "192.168.1.5"),
            Nic("Wi-Fi", "Intel", "192.168.0.10", t: NetworkInterfaceType.Wireless80211),
        });
        Assert.Equal(new[] { IPAddress.Parse("192.168.1.5"), IPAddress.Parse("192.168.0.10") }, r);
    }

    [Fact]
    public void Choose_RealSemGatewayVemDepoisDaComGateway()
    {
        var r = NetworkAddresses.Choose(new[]
        {
            Nic("Ethernet", "Realtek", "10.0.0.5", gw: false),
            Nic("Wi-Fi", "Intel", "192.168.0.10"),
        });
        Assert.Equal(new[] { IPAddress.Parse("192.168.0.10"), IPAddress.Parse("10.0.0.5") }, r);
    }
}
