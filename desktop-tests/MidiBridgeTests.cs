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

        /// <summary>Se definido, o Open avisa que entrou e espera este sinal (driver travado).</summary>
        public ManualResetEventSlim? Entered;
        public ManualResetEventSlim? Release;

        public bool Open(int index, Action<int> onShort)
        {
            if (Release is not null)
            {
                Entered?.Set();
                Release.Wait();
            }
            Opens.Add(index);
            if (FailOpen.Contains(index)) return false;
            Callbacks[index] = onShort;
            return true;
        }

        /// <summary>Se definido, o Close fica preso até o teste soltar (driver travado em midiInClose).</summary>
        public ManualResetEventSlim? CloseGate;

        public void Close(int index)
        {
            CloseGate?.Wait();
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
    public void StopNaoTravaComODriverPresoNoFechamento()
    {
        _source.Present = new() { "A" };
        _bridge.Scan();
        _source.CloseGate = new ManualResetEventSlim(false);
        var stop = Task.Run(_bridge.Stop);
        try
        {
            // O limite é 2 s; com folga de sobra para máquina lenta.
            Assert.True(stop.Wait(TimeSpan.FromSeconds(6)), "Stop ficou preso no driver");
        }
        finally
        {
            _source.CloseGate.Set();
        }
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
        _bridge.HandlePageMessage("stagecue:midi:hello");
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
        _bridge.HandlePageMessage("stagecue:midi:hello");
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
        var source = new FakeSource();
        var bridge = new MidiBridge(source, new FakePage(), () => true);
        bridge.Start();
        bridge.Stop();
        bridge.Stop();
        bridge.Start(); // depois do Stop não volta a ler
        bridge.Scan();
        Assert.Empty(source.Opens);
        Assert.Empty(source.Closes);
    }

    private List<string> Notices() => _page.OfType("stagecue:midi:notice")
        .Select(n => n.GetProperty("kind").GetString() + " " + n.GetProperty("name").GetString())
        .ToList();

    [Fact]
    public async Task HelloNaoEsperaLeituraTravadaNoDriver()
    {
        _source.Present = new() { "Pad" };
        _source.FailOpen.Add(0);
        _bridge.Scan(); // Pad em uso, sem página ainda
        _source.Present = new() { "Pad", "Outro" };
        using var entered = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        _source.Entered = entered;
        _source.Release = release;
        var scan = Task.Run(_bridge.Scan);
        Assert.True(entered.Wait(TimeSpan.FromSeconds(10)));

        // A leitura está presa dentro do Open, segurando a trava dela: a janela não pode esperar.
        var hello = Task.Run(() => _bridge.HandlePageMessage("stagecue:midi:hello"));
        var respondeu = await Task.WhenAny(hello, Task.Delay(TimeSpan.FromSeconds(5))) == hello;
        release.Set();
        await scan.WaitAsync(TimeSpan.FromSeconds(10));

        Assert.True(respondeu);
        Assert.Contains("busy Pad", Notices());
    }

    [Fact]
    public void EmUsoNaAberturaChegaNoHelloUmaVezSo()
    {
        // Abertura do app: a primeira leitura roda antes de a página existir.
        _source.Present = new() { "Pad" };
        _source.FailOpen.Add(0);
        _bridge.Scan();
        Assert.Empty(Notices());

        _bridge.HandlePageMessage("stagecue:midi:hello");
        Assert.Equal(new[] { "busy Pad" }, Notices());

        _bridge.Scan();
        _bridge.Scan();
        Assert.Equal(new[] { "busy Pad" }, Notices());
    }

    [Fact]
    public void RecargaGuardaOsAvisosParaOHelloDaPaginaNova()
    {
        _bridge.HandlePageMessage("stagecue:midi:hello");
        _source.Present = new() { "A" };
        _bridge.Scan();
        _bridge.PageReloading();
        _page.Posts.Clear();

        _source.Present = new() { "A", "B" };
        _source.FailOpen.Add(1);
        _bridge.Scan();
        Assert.Empty(Notices());

        _bridge.HandlePageMessage("stagecue:midi:hello");
        Assert.Equal(new[] { "busy B" }, Notices());
        Assert.Equal(new[] { "A" }, Names(_page.OfType("stagecue:midi:devices").Last()));
    }

    [Fact]
    public void DoisIguaisTirarOPrimeiroReabreOQueFicou()
    {
        _bridge.HandlePageMessage("stagecue:midi:hello");
        _source.Present = new() { "X", "X" };
        _bridge.Scan();
        _page.Posts.Clear();

        // Saiu o primeiro X: o que ficou passa a ser o aparelho 0, e a alça velha do 0 é do que saiu.
        _source.Present = new() { "X" };
        _bridge.Scan();

        Assert.Equal(new[] { 0, 1 }, _source.Closes.OrderBy(i => i));
        Assert.Equal(new[] { 0, 1, 0 }, _source.Opens); // reaberto no índice 0
        Assert.Equal(new[] { "disconnected X" }, Notices());
        Assert.Equal(new[] { "X" }, Names(_page.OfType("stagecue:midi:devices").Last()));

        _page.Posts.Clear();
        _source.Callbacks[0](0x00403690);
        Assert.Single(_page.OfType("stagecue:midi:message"));
    }

    [Fact]
    public void DoisIguaisSaiuOAbertoEFicouOEmUsoNaoGuardaAlcaMorta()
    {
        _bridge.HandlePageMessage("stagecue:midi:hello");
        _source.Present = new() { "X", "X" };
        _source.FailOpen.Add(1);
        _bridge.Scan();
        _page.Posts.Clear();

        // Saiu o X aberto; o que estava em uso agora é o 0 e continua em uso.
        _source.Present = new() { "X" };
        _source.FailOpen.Clear();
        _source.FailOpen.Add(0);
        _bridge.Scan();

        Assert.Contains(0, _source.Closes);
        Assert.False(_source.Callbacks.ContainsKey(0));
        Assert.Empty(Names(_page.OfType("stagecue:midi:devices").Last()));
        _bridge.Scan();
        Assert.Equal(new[] { "busy X" }, Notices());
    }

    [Fact]
    public void DoisIguaisChegarOutroReabreSemAvisarEmUso()
    {
        _bridge.HandlePageMessage("stagecue:midi:hello");
        _source.Present = new() { "X" };
        _bridge.Scan();
        _page.Posts.Clear();

        // Chegou outro X: o Windows pode tê-lo posto antes do que já estava aberto.
        _source.Present = new() { "X", "X" };
        _bridge.Scan();

        Assert.Equal(new[] { 0 }, _source.Closes);
        Assert.Equal(new[] { 0, 0, 1 }, _source.Opens.OrderBy(i => i));
        Assert.Equal(new[] { "connected X (2)" }, Notices());
        Assert.Equal(new[] { "X", "X (2)" }, Names(_page.OfType("stagecue:midi:devices").Last()));
    }
}
