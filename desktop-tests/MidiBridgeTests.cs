using System.Text.Json;
using GoStage.Desktop.Midi;
using Xunit;

namespace GoStage.Desktop.Tests;

public sealed class MidiBridgeTests
{
    /// <summary>Fonte falsa: os aparelhos são uma lista que o teste troca; guarda quem abriu e fechou.</summary>
    private sealed class FakeSource : IMidiSource
    {
        public List<string> Present = new();
        public readonly Dictionary<int, Action<int>> Callbacks = new();
        public readonly List<int> Opens = new();
        public readonly List<int> Closes = new();
        public readonly HashSet<int> FailOpen = new();
        public readonly HashSet<int> ThrowOnClose = new();

        public IReadOnlyList<string> Names() => Present.ToArray();

        public bool Open(int index, Action<int> onShort)
        {
            Opens.Add(index);
            if (FailOpen.Contains(index)) return false;
            Callbacks[index] = onShort;
            return true;
        }

        public void Close(int index)
        {
            Closes.Add(index);
            Callbacks.Remove(index);
            if (ThrowOnClose.Contains(index)) throw new InvalidOperationException("driver caiu");
        }
    }

    /// <summary>Página falsa: roda na hora (sem thread de janela) e guarda o que recebeu.</summary>
    private sealed class FakePage : IMidiPage
    {
        public readonly List<string> Posts = new();
        public bool ThrowOnPost;
        public void Invoke(Action action) => action();

        public void Post(string json)
        {
            if (ThrowOnPost) throw new InvalidOperationException("página caiu");
            Posts.Add(json);
        }

        public List<JsonElement> OfType(string type) => Posts
            .Select(p => JsonDocument.Parse(p).RootElement)
            .Where(r => r.GetProperty("type").GetString() == type)
            .ToList();
    }

    private readonly FakeSource _source = new();
    private readonly FakePage _page = new();
    private readonly MidiBridge _bridge;

    public MidiBridgeTests() => _bridge = new MidiBridge(_source, _page, () => true);

    private static string[] Names(JsonElement devices) =>
        devices.GetProperty("names").EnumerateArray().Select(n => n.GetString()!).ToArray();

    [Fact]
    public void HelloRespondeComOsAparelhos()
    {
        _source.Present = new() { "Pad", "Pad" };
        _bridge.Scan();
        _page.Posts.Clear();

        _bridge.HandlePageMessage("stagecue:midi:hello");

        var devices = Assert.Single(_page.OfType("stagecue:midi:devices"));
        Assert.Equal(new[] { "Pad", "Pad (2)" }, Names(devices));
    }

    [Fact]
    public void HelloSemAparelhoMandaListaVazia()
    {
        _bridge.HandlePageMessage("stagecue:midi:hello");
        var devices = Assert.Single(_page.OfType("stagecue:midi:devices"));
        Assert.Empty(Names(devices));
    }

    [Fact]
    public void MensagemCurtaViraJsonParaAPagina()
    {
        _source.Present = new() { "Pad" };
        _bridge.Scan();
        _page.Posts.Clear();

        _source.Callbacks[0](0x00403690);

        var json = Assert.Single(_page.Posts);
        Assert.Equal("{\"type\":\"stagecue:midi:message\",\"status\":144,\"data1\":54,\"data2\":64}", json);
    }

    [Fact]
    public void ClockNaoGeraNada()
    {
        _source.Present = new() { "Pad" };
        _bridge.Scan();
        _page.Posts.Clear();

        _source.Callbacks[0](0xF8);

        Assert.Empty(_page.Posts);
    }

    [Fact]
    public void ExcecaoDaPaginaNaoEscapaDoCallback()
    {
        _source.Present = new() { "Pad" };
        _bridge.Scan();
        _page.ThrowOnPost = true;

        var erro = Record.Exception(() => _source.Callbacks[0](0x00403690));

        Assert.Null(erro);
    }

    [Fact]
    public void JanelaFechadaNaoRecebe()
    {
        var page = new FakePage();
        var bridge = new MidiBridge(_source, page, () => false);
        _source.Present = new() { "Pad" };
        bridge.Scan();

        _source.Callbacks[0](0x00403690);

        Assert.Empty(page.Posts);
    }

    [Fact]
    public void StopFechaTodosMesmoComUmFalhando()
    {
        _source.Present = new() { "A", "B", "C" };
        _bridge.Scan();
        _source.ThrowOnClose.Add(1);

        _bridge.Stop();

        Assert.Equal(new[] { 0, 1, 2 }, _source.Closes.OrderBy(i => i));
    }

    [Fact]
    public void DepoisDoStopALeituraNaoAbreMais()
    {
        _bridge.Stop();
        _source.Present = new() { "A" };
        _bridge.Scan();
        Assert.Empty(_source.Opens);
    }

    [Fact]
    public void AvisosEListaVaoParaAPagina()
    {
        _source.Present = new() { "A" };
        _bridge.Scan();
        Assert.Empty(_page.OfType("stagecue:midi:notice"));
        Assert.Equal(new[] { "A" }, Names(_page.OfType("stagecue:midi:devices").Last()));

        _source.Present = new() { "A", "B" };
        _source.FailOpen.Add(1);
        _bridge.Scan();
        _bridge.Scan();
        var busy = Assert.Single(_page.OfType("stagecue:midi:notice"));
        Assert.Equal("busy", busy.GetProperty("kind").GetString());
        Assert.Equal("B", busy.GetProperty("name").GetString());

        _page.Posts.Clear();
        _source.Present = new() { "B" };
        _source.FailOpen.Clear();
        _bridge.Scan();
        var avisos = _page.OfType("stagecue:midi:notice")
            .Select(n => n.GetProperty("kind").GetString() + " " + n.GetProperty("name").GetString());
        Assert.Equal(new[] { "connected B", "disconnected A" }, avisos.OrderBy(a => a));
        Assert.Equal(new[] { "B" }, Names(_page.OfType("stagecue:midi:devices").Last()));
    }

    [Fact]
    public void AparelhoQueMudouDePosicaoEReabertoNoIndiceNovo()
    {
        _source.Present = new() { "A", "B" };
        _bridge.Scan();
        _page.Posts.Clear();

        // A saiu: B passa a ser o aparelho 0 no Windows.
        _source.Present = new() { "B" };
        _bridge.Scan();

        Assert.Contains(0, _source.Closes); // A
        Assert.Contains(1, _source.Closes); // B no índice velho
        Assert.True(_source.Callbacks.ContainsKey(0)); // B reaberto no índice novo
        var aviso = Assert.Single(_page.OfType("stagecue:midi:notice"));
        Assert.Equal("disconnected", aviso.GetProperty("kind").GetString());

        // Um aparelho novo no índice 1 não colide com o B.
        _source.Present = new() { "B", "C" };
        _bridge.Scan();
        Assert.True(_source.Callbacks.ContainsKey(1));
    }

    [Fact]
    public void StartEStopSemAparelhoNaoTravam()
    {
        var bridge = new MidiBridge(new FakeSource(), new FakePage(), () => true);
        bridge.Start();
        bridge.Stop();
        bridge.Stop();
    }
}
