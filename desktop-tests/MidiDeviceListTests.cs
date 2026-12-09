using GoStage.Desktop.Midi;
using Xunit;

namespace GoStage.Desktop.Tests;

public sealed class MidiDeviceListTests
{
    private static readonly Func<string, bool> AbreTudo = _ => true;

    [Fact]
    public void PrimeiraLeituraAbreSemAvisos()
    {
        var list = new MidiDeviceList();
        var scan = list.Next(new[] { "A" }, AbreTudo);
        Assert.Equal(new[] { "A" }, scan.Opened);
        Assert.Empty(scan.Closed);
        Assert.Empty(scan.Notices);
        Assert.Equal(new[] { "A" }, list.Connected);
    }

    [Fact]
    public void AparelhoNovoAvisaConectadoESumirAvisaDesconectado()
    {
        var list = new MidiDeviceList();
        list.Next(new[] { "A" }, AbreTudo);

        var entrou = list.Next(new[] { "A", "B" }, AbreTudo);
        Assert.Equal(new[] { "B" }, entrou.Opened);
        Assert.Equal(new[] { new MidiNotice("connected", "B") }, entrou.Notices);
        Assert.Equal(new[] { "A", "B" }, list.Connected);

        var saiu = list.Next(new[] { "A" }, AbreTudo);
        Assert.Empty(saiu.Opened);
        Assert.Equal(new[] { "B" }, saiu.Closed);
        Assert.Equal(new[] { new MidiNotice("disconnected", "B") }, saiu.Notices);
        Assert.Equal(new[] { "A" }, list.Connected);
    }

    [Fact]
    public void EmUsoAvisaUmaVezSoEConectaQuandoAbrir()
    {
        var list = new MidiDeviceList();
        var avisos = new List<MidiNotice>();
        for (var i = 0; i < 3; i++)
        {
            var scan = list.Next(new[] { "C" }, _ => false);
            Assert.Empty(scan.Opened);
            avisos.AddRange(scan.Notices);
        }
        Assert.Equal(new[] { new MidiNotice("busy", "C") }, avisos);
        Assert.Empty(list.Connected);

        var abriu = list.Next(new[] { "C" }, AbreTudo);
        Assert.Equal(new[] { "C" }, abriu.Opened);
        Assert.Equal(new[] { new MidiNotice("connected", "C") }, abriu.Notices);
    }

    [Fact]
    public void NomesIguaisGanhamNumero()
    {
        Assert.Equal(new[] { "X", "X (2)", "Y", "X (3)" }, MidiDeviceList.DisplayNames(new[] { "X", "X", "Y", "X" }));

        var list = new MidiDeviceList();
        var abertos = new List<string>();
        list.Next(MidiDeviceList.DisplayNames(new[] { "X", "X" }), n => { abertos.Add(n); return true; });
        Assert.Equal(new[] { "X", "X (2)" }, abertos);
        Assert.Equal(new[] { "X", "X (2)" }, list.Connected);
    }

    [Fact]
    public void EsquecidoTentaDeNovoNaProximaLeitura()
    {
        var list = new MidiDeviceList();
        list.Next(new[] { "A" }, AbreTudo);
        list.Forget("A");
        Assert.Empty(list.Connected);

        var scan = list.Next(new[] { "A" }, AbreTudo);
        Assert.Equal(new[] { "A" }, scan.Opened);
        Assert.Equal(new[] { new MidiNotice("connected", "A") }, scan.Notices);
    }
}
