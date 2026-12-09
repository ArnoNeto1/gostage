using GoStage.Desktop.Midi;
using Xunit;

namespace GoStage.Desktop.Tests;

public sealed class MidiMessageTests
{
    [Fact]
    public void NoteOnVira_status_data1_data2()
    {
        var m = MidiMessage.FromWinmm(0x00403690);
        Assert.Equal(new MidiShort(0x90, 0x36, 0x40), m);
    }

    [Theory]
    [InlineData(0x80)]
    [InlineData(0xB0)]
    public void AceitaNoteOffECc(int status) => Assert.NotNull(MidiMessage.FromWinmm(status | 0x4000));

    [Theory]
    [InlineData(0xF8)] // clock
    [InlineData(0xE0)] // pitch bend
    [InlineData(0x7F)] // status < 0x80
    [InlineData(0xC0)] // program change
    [InlineData(0xA0)] // aftertouch por nota
    public void IgnoraOutrasMensagens(int dw) => Assert.Null(MidiMessage.FromWinmm(dw));
}
